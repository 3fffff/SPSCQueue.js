const CACHE_LINE = 64;  // bytes (ARM/Intel/x64 standard)

export type TypedArray = | Int8Array | Uint8Array | Int16Array | Uint16Array
    | Int32Array | Uint32Array | Float32Array | Float64Array;
export type TypedArrayConstructor = new (buffer: SharedArrayBuffer, byteOffset?: number | undefined, length?: number | undefined) => TypedArray;

// SPSC RING BUFFER (wait-Free, Cache-Aligned)
export class SPSC<T extends number = number> {
    private sharedbuffer: SharedArrayBuffer;
    private view: Int32Array;        // For Atomics (always 32-bit words)
    private data: TypedArray;        // For typed data access

    private cap: number;

    // Memory offsets (in 32-bit WORDS)
    private hOff: number;
    private tOff: number;
    private cachedReader: number;
    private cachedWriter: number;
    private localReader: number;
    private localWriter: number;
    private notify: boolean = false;

    constructor(capacity: number, type: TypedArrayConstructor, buffer?: SharedArrayBuffer, notify?: boolean) {
        const cap = capacity ?? 64;
        const Type = type ?? Int32Array;

        this.cap = cap;

        const elemBytes = (Type as any).BYTES_PER_ELEMENT;

        // Memory layout: [head:64B][tail:64B][data:cap x elemBytes]
        const dataBytes = cap * elemBytes;
        const totalBytes = CACHE_LINE * 2 + dataBytes;
        // Word offsets (byte offset / 4)
        this.hOff = 0;
        this.tOff = CACHE_LINE / 4;
        if (notify === undefined)
            this.notify = false
        else this.notify = notify

        if (!buffer) {
            this.sharedbuffer = new SharedArrayBuffer(totalBytes);
            this.view = new Int32Array(this.sharedbuffer);
            this.data = new type(this.sharedbuffer, CACHE_LINE * 2, cap);
            // Initialize indices
            Atomics.store(this.view, this.hOff, 0);
            Atomics.store(this.view, this.tOff, 0);
        }
        else {
            this.sharedbuffer = buffer;
            this.view = new Int32Array(this.sharedbuffer);
            this.data = new type(this.sharedbuffer, CACHE_LINE * 2, cap);
        }

        // Init thread-local state
        this.localReader = Atomics.load(this.view, this.tOff);
        this.cachedWriter = this.localReader;
        this.localWriter = Atomics.load(this.view, this.hOff);
        this.cachedReader = this.localWriter;
    }

    // PRODUCER
    push(v: T): boolean {
        const head = this.localWriter;
        let nextHead = (head + 1);
        if (nextHead == this.cap)
            nextHead = 0;
        if (nextHead === this.cachedReader) {
            this.cachedReader = Atomics.load(this.view, this.tOff);
            if (nextHead == this.cachedReader) return false;
        }

        this.data[head] = v;
        this.localWriter = nextHead;
        Atomics.store(this.view, this.hOff, nextHead);
        if (this.notify)
            Atomics.notify(this.view, this.hOff, 1)
        return true;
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

    // CONSUMER
    pop(): T | null {
        const result = this.waitForData()
        if (result == false) return null;

        const tail = this.localReader;

        const v = this.data[tail] as T;
        let nextTail = (tail + 1);
        if (nextTail == this.cap)
            nextTail = 0;
        this.localReader = nextTail;
        Atomics.store(this.view, this.tOff, nextTail);

        return v;
    }

    pushBatch(source: TypedArray, length?: number, offset: number = 0): number {
        const len = length ?? (source.length - offset);
        if (len <= 0) return 0;

        let head = this.localWriter;
        let tail = this.cachedReader;

        let used = (head >= tail) ? (head - tail) : (this.cap - tail + head);
        let free = this.cap - 1 - used;

        if (free < len) {
            this.cachedReader = Atomics.load(this.view, this.tOff);
            tail = this.cachedReader;
            used = (head >= tail) ? (head - tail) : (this.cap - tail + head);
            free = this.cap - 1 - used;
            if (free < len) return 0;
        }

        const spaceToEnd = this.cap - head;
        if (len <= spaceToEnd) {
            this.data.set(source.subarray(offset, offset + len), head);
        } else {
            this.data.set(source.subarray(offset, offset + spaceToEnd), head);
            this.data.set(source.subarray(offset + spaceToEnd, offset + len), 0);
        }

        this.localWriter = (head + len);
        if (this.localWriter >= this.cap)
            this.localWriter -= this.cap;
        Atomics.store(this.view, this.hOff, this.localWriter);
        if (this.notify)
            Atomics.notify(this.view, this.hOff, 1)

        return len;
    }

    // CONSUMER: Batch process
    popAll(fn: (v: T) => void): number {

        const result = this.waitForData()
        if (result == false) return 0;
        let count = 0;

        let tail = this.localReader;
        const headSnapshot = this.cachedWriter;

        while (tail !== headSnapshot) {
            fn(this.data[tail] as T);
            tail = (tail + 1);
            if (tail == this.cap) tail = 0;
            count++;
        }
        if (count > 0) {
            this.localReader = tail
            Atomics.store(this.view, this.tOff, this.localReader);
        }
        return count;
    }

    used(): number {
        const head = Atomics.load(this.view, this.hOff);
        const tail = Atomics.load(this.view, this.tOff);
        return (head >= tail) ? (head - tail) : (this.cap - tail + head);
    }

    free(): number {
        return this.cap - 1 - this.used();
    }

    // UTILS
    get buffer(): SharedArrayBuffer { return this.sharedbuffer; }
    get Capacity(): number { return this.cap; }
}
