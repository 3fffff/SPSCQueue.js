export const TYPES = {
    int8: { bytes: 1, signed: true, float: false },
    uint8: { bytes: 1, signed: false, float: false },
    int16: { bytes: 2, signed: true, float: false },
    uint16: { bytes: 2, signed: false, float: false },
    int32: { bytes: 4, signed: true, float: false },
    uint32: { bytes: 4, signed: false, float: false },
    int64: { bytes: 8, signed: true, float: false },
    uint64: { bytes: 8, signed: false, float: false },
    float32: { bytes: 4, signed: false, float: true },
    float64: { bytes: 8, signed: false, float: true },
} as const;

const DV_METHODS: Record<TypeName, string> = {
    int8: 'Int8', uint8: 'Uint8',
    int16: 'Int16', uint16: 'Uint16',
    int32: 'Int32', uint32: 'Uint32',
    int64: 'BigInt64', uint64: 'BigUint64',
    float32: 'Float32', float64: 'Float64'
};

export type InferFieldType<F extends FieldDef> = F extends readonly [infer T extends TypeName, infer C extends number]
    ? (C extends 1 
        ? ResolveScalar<T> 
        : { length: number }) 
    : F extends readonly [infer T extends TypeName]
    ? ResolveScalar<T>
    : never;

type ResolveScalar<T extends TypeName> = T extends 'int64' | 'uint64' ? bigint : number;

export type InferStruct<T extends StructDef> = {
    -readonly [K in keyof T]: InferFieldType<T[K]>;
};

export type TypeName = keyof typeof TYPES;
export type FieldDef = readonly [TypeName, number?]; 

export type StructDef = {
    readonly [key: string]: FieldDef;
};

const classCache = new Map<string, new (...args: any[]) => any>();

export class Struct<T extends StructDef = StructDef> {
    #buffer!: ArrayBufferLike;
    #bytes!: Uint8Array;
    #definition: T;
    #pack: number;
    _le: boolean;
    _view!: DataView;
    _offsets: Record<keyof T, number>;

    size: number;

    constructor(def: T, pack?: number, le?: boolean, buffer?: ArrayBufferLike) {
        this.#definition = def;
        this.#pack = pack ?? 1;
        this._le = le ?? true;

        const { size, offsets } = Struct.#calcLayout(def, this.#pack);
        this.size = size;
        this._offsets = offsets as Record<keyof T, number>;

        const cacheKey = JSON.stringify({ def, pack, le });
        let SpecificClass = classCache.get(cacheKey);
        if (!SpecificClass) {
            SpecificClass = Struct.#compileSpecificClass(def, le ?? true);
            classCache.set(cacheKey, SpecificClass!);
        }
        Object.setPrototypeOf(this, SpecificClass!.prototype);

        const initialBuffer = buffer ?? new ArrayBuffer(size);
        this.updateMapping(initialBuffer, 0);
    }

    updateMapping(buffer: ArrayBufferLike, byteOffset: number) {
        this.#buffer = buffer;
        this._view = new DataView(buffer, byteOffset, this.size);
        this.#bytes = new Uint8Array(buffer, byteOffset, this.size);
    }

    static #calcLayout(def: StructDef, pack = 1): { size: number; offsets: Record<string, number> } {
        let offset = 0;
        const packLimit = pack === 0 ? 8 : Math.min(pack, 8);
        const offsets: Record<string, number> = {};
        let maxAlign = 1;

        for (const [name, [typeName, cnt = 1]] of Object.entries(def)) {
            const info = TYPES[typeName as TypeName];
            if (!info) continue;

            const fieldAlign = pack === 1 ? 1 : Math.min(info.bytes, packLimit);
            offset = Math.ceil(offset / fieldAlign) * fieldAlign;
            offsets[name] = offset;

            maxAlign = Math.max(maxAlign, fieldAlign);
            offset += info.bytes * cnt;
        }

        if (pack > 1) {
            const structAlign = Math.min(maxAlign, packLimit);
            offset = Math.ceil(offset / structAlign) * structAlign;
        }

        return { size: offset, offsets };
    }

    static #compileSpecificClass(def: StructDef, le: boolean): any {
        const SpecificStruct = class extends Struct {
            constructor() { super({} as any); }
        };

        for (const [name, [typeName, cnt = 1]] of Object.entries(def)) {
            const methodSuffix = DV_METHODS[typeName];
            const isArray = cnt > 1;
            const stride = TYPES[typeName].bytes;
            const isBytes1 = stride === 1;
            const leArg = isBytes1 ? '' : `, this._le`;

            if (!isArray) {
                // compile standerd getters/setters
                const getter = new Function(`return this._view.get${methodSuffix}(this._offsets["${name}"]${leArg});`);
                const setter = new Function('v', `this._view.set${methodSuffix}(this._offsets["${name}"], v${leArg});`);

                Object.defineProperty(SpecificStruct.prototype, name, {
                    enumerable: true,
                    configurable: true,
                    get: getter as any,
                    set: setter as any
                });
            } else {
                //  get_nameField(index)
                (SpecificStruct.prototype as any)[`get_${name}`] = new Function('idx', `
                    return this._view.get${methodSuffix}(this._offsets["${name}"] + (idx * ${stride})${leArg});
                `);

                //  set_nameField(index, value)
                (SpecificStruct.prototype as any)[`set_${name}`] = new Function('idx', 'v', `
                    this._view.set${methodSuffix}(this._offsets["${name}"] + (idx * ${stride}), v${leArg});
                `);

                // set_batch_nameField(arrayLike)
                (SpecificStruct.prototype as any)[`set_batch_${name}`] = new Function('source', `
                    const len = Math.min(source.length, ${cnt});
                    const base = this._offsets["${name}"];
                    for (let i = 0; i < len; i++) {
                        this._view.set${methodSuffix}(base + (i * ${stride}), source[i]${leArg});
                    }
                `);
            }
        }

        return SpecificStruct;
    }

    copyBufferFromStruct(targetBuffer: Uint8Array, targetOffset: number) {
        targetBuffer.set(this.#bytes, targetOffset);
    }

    setDataToStruct(sourceBuffer: Uint8Array, sourceOffset: number) {
        this.#bytes.set(sourceBuffer.subarray(sourceOffset, sourceOffset + this.size));
    }

    static toView(v: Struct, externalBuffer: Uint8Array, byteOffset: number): boolean {
        v.updateMapping(externalBuffer.buffer, externalBuffer.byteOffset + byteOffset);
        return true;
    }

    clone() {
        const c = new Struct(this.#definition, this.#pack, this._le);
        c.#bytes.set(this.#bytes);
        return c;
    }

    get byteLength() { return this.size; }
    get buffer() { return this.#buffer; }
    get byteOffset(): number { return this._view.byteOffset; }
    get bytes() { return this.#bytes; }

    static size(def: StructDef, pack = 1): number {
        return Struct.#calcLayout(def, pack).size;
    }
}
