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

export type TypeName = keyof typeof TYPES;
export type FieldDef = readonly [TypeName] | readonly [TypeName, number];
export type StructDef = Record<string, FieldDef>;

const classCache = new Map<string, new (...args: any[]) => any>();

export class Struct<T extends StructDef = StructDef> {
    _buffer!: ArrayBufferLike;
    _view!: DataView;
    _bytes!: Uint8Array;
    _definition: T;
    _pack: number;
    _le: boolean;
    _offsets: Record<keyof T, number>;
    
    // Кэш для массивов переведен на Map для удобной работы по строковым именам полей
    _arrayViews = new Map<string, any>(); 

    size: number;

    constructor(def: T, pack?: number, le?: boolean, buffer?: ArrayBufferLike) {
        this._definition = def;
        this._pack = pack ?? 1;
        this._le = le ?? true;

        const { size, offsets } = Struct.#calcLayout(def, this._pack);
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
        this._buffer = buffer;
        this._view = new DataView(buffer, byteOffset, this.size);
        this._bytes = new Uint8Array(buffer, byteOffset, this.size);
        
        // Быстрая очистка кэша массивов при смене буфера
        this._arrayViews.clear();
    }

    _getArray(fieldName: string, off: number, typeName: TypeName, cnt: number) {
        let view = this._arrayViews.get(fieldName);
        if (view === undefined) {
            const absoluteOffset = this._view.byteOffset + off;

            if (typeName === 'uint8') {
                view = new Uint8Array(this._buffer, absoluteOffset, cnt);
            } else if (typeName === 'int8') {
                view = new Int8Array(this._buffer, absoluteOffset, cnt);
            } else {
                view = this.#createUnalignedView(absoluteOffset, cnt, typeName);
            }
            this._arrayViews.set(fieldName, view);
        }
        return view;
    }

    // Запись в массив
    _setArray(fieldName: string, off: number, typeName: TypeName, cnt: number, val: any) {
        const view = this._getArray(fieldName, off, typeName, cnt);
        view.set(val);
    }

    #createUnalignedView(offset: number, cnt: number, typeName: TypeName) {
        const stride = TYPES[typeName].bytes;
        const method = DV_METHODS[typeName];
        const obj = {
            length: cnt,
            set: (source: any) => {
                const len = Math.min(source.length, cnt);
                for (let i = 0; i < len; i++) {
                    (this._view as any)[`set${method}`](offset + (i * stride), source[i], this._le);
                }
            }
        };
        for (let i = 0; i < cnt; i++) {
            Object.defineProperty(obj, i, {
                get: () => (this._view as any)[`get${method}`](offset + (i * stride), this._le),
                set: (v) => (this._view as any)[`set${method}`](offset + (i * stride), v, this._le),
                enumerable: true
            });
        }
        return obj;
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

            let getter: Function;
            let setter: Function;

            if (!isArray) {
                const isBytes1 = TYPES[typeName].bytes === 1;
                const leArg = isBytes1 ? '' : `, this._le`;
                
                getter = new Function(`return this._view.get${methodSuffix}(this._offsets["${name}"]${leArg});`);
                setter = new Function('v', `this._view.set${methodSuffix}(this._offsets["${name}"], v${leArg});`);
            } else {
                // Изящный вызов методов базового класса. Никакой генерации внутренних классов!
                getter = new Function(`
                    return this._getArray("${name}", this._offsets["${name}"], "${typeName}", ${cnt});
                `);

                setter = new Function('v', `
                    this._setArray("${name}", this._offsets["${name}"], "${typeName}", ${cnt}, v);
                `);
            }

            Object.defineProperty(SpecificStruct.prototype, name, {
                enumerable: true,
                configurable: true,
                get: getter as any,
                set: setter as any
            });
        }

        return SpecificStruct;
    }

    copyBufferFromStruct(targetBuffer: Uint8Array, targetOffset: number) {
        targetBuffer.set(this._bytes, targetOffset);
    }

    setDataToStruct(sourceBuffer: Uint8Array, sourceOffset: number) {
        this._bytes.set(sourceBuffer.subarray(sourceOffset, sourceOffset + this.size));
    }

    static toView(v: Struct, externalBuffer: Uint8Array, byteOffset: number): boolean {
        v.updateMapping(externalBuffer.buffer, externalBuffer.byteOffset + byteOffset);
        return true;
    }

    clone() {
        const c = new Struct(this._definition, this._pack, this._le);
        c._bytes.set(this._bytes);
        return c;
    }

    get byteLength() { return this.size; }
    get buffer() { return this._buffer; }
    get byteOffset(): number { return this._view.byteOffset; }
    get bytes() { return this._bytes; }

    static size(def: StructDef, pack = 1): number {
        return Struct.#calcLayout(def, pack).size;
    }
}
