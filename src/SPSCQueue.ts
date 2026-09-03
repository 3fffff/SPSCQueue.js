import { Struct, StructDef } from "./Struct.js";

const CACHE_LINE = 64;  // bytes

export interface StructQueueOpts<D extends StructDef> {
    capacity?: number;
    structDef: D;
    pack: number;
    buffer?: SharedArrayBuffer;
}

export class SPSCQueue {
    private readonly sharedBuffer: SharedArrayBuffer;
    private readonly view: Int32Array;
    private readonly data: Uint8Array;

    private readonly cap: number;
    private readonly structSize: number;

    // Memory offsets (in 32-bit words)
    private readonly hOff: number;
    private readonly tOff: number;

    // Thread-local state & Read caches
    private localReader: number;
    private localWriter: number;
    private cachedReader: number;
    private cachedWriter: number;

    private readonly structDef: StructDef;
    private tmp: Struct<StructDef>;
    private notify: boolean = false;

    constructor(opts: StructQueueOpts<StructDef>, notify?: boolean) {
        const cap = opts.capacity ?? 64;
        this.structDef = opts.structDef;
        this.cap = cap;

        this.tmp = new Struct(this.structDef, opts.pack);
        this.structSize = this.tmp.size;

        // Memory layout: [head:64B][tail:64B][data:cap x structSize]
        const dataBytes = this.cap * this.structSize;
        const totalBytes = CACHE_LINE * 2 + dataBytes;

        this.hOff = 0;
        this.tOff = CACHE_LINE / 4; // 16 words = 64 bytes

        if (notify === undefined)
            this.notify = false
        else this.notify = notify

        if (!opts.buffer) {
            this.sharedBuffer = new SharedArrayBuffer(totalBytes);
            this.view = new Int32Array(this.sharedBuffer);
            this.data = new Uint8Array(this.sharedBuffer, CACHE_LINE * 2, dataBytes);
            Atomics.store(this.view, this.hOff, 0);
            Atomics.store(this.view, this.tOff, 0);
        } else {
            if (opts.buffer.byteLength !== totalBytes) throw new Error("Buffer size mismatch");
            this.sharedBuffer = opts.buffer;
            this.view = new Int32Array(this.sharedBuffer);
            this.data = new Uint8Array(this.sharedBuffer, CACHE_LINE * 2, dataBytes);
        }

        // Init thread-local state
        this.localReader = Atomics.load(this.view, this.tOff);
        this.cachedWriter = this.localReader;
        this.localWriter = Atomics.load(this.view, this.hOff);
        this.cachedReader = this.localWriter;
    }

    push(value: Struct<StructDef>): boolean {
        const head = this.localWriter;
        let nextHead = (head + 1);
        if (nextHead == this.cap)
            nextHead = 0;
        if (nextHead === this.cachedReader) {
            this.cachedReader = Atomics.load(this.view, this.tOff);
            if (nextHead === this.cachedReader) return false;
        }

        const byteOffset = head * this.structSize;
        this.data.set(value.bytes, byteOffset);

        this.localWriter = nextHead;
        Atomics.store(this.view, this.hOff, nextHead);
        if (this.notify)
            Atomics.notify(this.view, this.hOff, 1)

        return true;
    }

    pushBatch(values: readonly Struct<StructDef>[], length?: number): number {
        const len = length ?? values.length;
        if (len === 0) return 0;

        const head = this.localWriter;
        const tail = this.cachedReader;

        let used = (head >= tail) ? (head - tail) : (this.cap - tail + head);
        let free = this.cap - 1 - used;

        if (free < len) {
            this.cachedReader = Atomics.load(this.view, this.tOff);
            const actualTail = this.cachedReader;
            used = (head >= actualTail) ? (head - actualTail) : (this.cap - actualTail + head);
            free = this.cap - 1 - used;
            //check if the numbers of elements int the array is greater then the number of free elements in the queue
            if (free < len) return 0;
        }

        let byteOffset = head * this.structSize;
        const toEnd = this.cap - head;
        const firstPart = Math.min(len, toEnd);
        const secondPart = len - firstPart;

        for (let i = 0; i < firstPart; i++) {
            const struct = values[i]
            this.data.set(struct.bytes, byteOffset);
            byteOffset += this.structSize;
        }

        if (secondPart > 0) {
            byteOffset = 0;
            for (let i = 0; i < secondPart; i++) {
                const struct = values[firstPart + i]
                this.data.set(struct.bytes, byteOffset);
                byteOffset += this.structSize;
            }
        }

        let nextHead = (head + len);
        if (nextHead >= this.cap)
            nextHead -= this.cap;
        this.localWriter = nextHead;
        Atomics.store(this.view, this.hOff, nextHead);
        if (this.notify)
            Atomics.notify(this.view, this.hOff, 1)

        return len;
    }

    waitForData(): boolean {
        const tail = this.localReader;
        if (this.cachedWriter === tail) {
            this.cachedWriter = Atomics.load(this.view, this.hOff);

            if (this.notify) {
                while (this.cachedWriter === tail) {
                    Atomics.wait(this.view, this.hOff, this.cachedWriter);
                    this.cachedWriter = Atomics.load(this.view, this.hOff);
                }
            }
            else if (this.cachedWriter === tail) {
                return false;
            }
        }
        return true
    }

    pop(): Struct<StructDef> | null {
        const result = this.waitForData()
        if (result == false) return null;

        const tail = this.localReader;
        const byteOffset = tail * this.structSize;

        this.tmp.setDataToStruct(this.data, byteOffset);

        let nextTail = (tail + 1);
        if (nextTail == this.cap)
            nextTail = 0;
        this.localReader = nextTail;
        Atomics.store(this.view, this.tOff, nextTail);

        return this.tmp;
    }

    popAll(fn: (value: Struct<StructDef>) => void): number {
        const result = this.waitForData()
        if (result == false) return 0;
        let tail = this.localReader;

        const headSnapshot = this.cachedWriter;
        let count = 0;

        while (tail !== headSnapshot) {
            const byteOffset = tail * this.structSize;

            this.tmp.setDataToStruct(this.data, byteOffset);

            fn(this.tmp as Struct<StructDef>);

            tail = (tail + 1);
            if (tail === this.cap)
                tail = 0;
            count++;

        }
        if (count > 0) {
            Atomics.store(this.view, this.tOff, tail);
            this.localReader = tail;
        }
        return count;
    }

    used(): number {
        const head = Atomics.load(this.view, this.hOff);
        const tail = Atomics.load(this.view, this.tOff);
        return (head - tail + this.cap) % this.cap;
    }

    free(): number {
        return this.cap - 1 - this.used();
    }

    get buffer(): SharedArrayBuffer { return this.sharedBuffer; }
    get StructSize(): number { return this.structSize; }
    get Capacity(): number { return this.cap; }
}
