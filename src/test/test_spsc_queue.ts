import { SPSCQueue } from "../SPSCQueue.js";
import { InferStruct, Struct } from "../Struct.js";

let queue: SPSCQueue;

self.onmessage = (e) => {
    if (e.data.type === 'init') {
        const structOpts: {
            structDef: any;
            pack: number;
            capacity: any;
            buffer: any;
        } = {
            structDef: e.data.structDef,
            pack: 4,
            capacity: e.data.capacity,
            buffer: e.data.buffer
        }
        queue = new SPSCQueue(structOpts);

        if (e.data.role == "producer")
            produce(structOpts);
        else if (e.data.role == "consumer")
            consume();
    }
};

function produce(structOpts: any) {
    const imageDef = {
        x: ['uint8'],
        y: ['uint8'],
        z: ['uint8'],
        w: ['uint32'],
        data: ['uint8', 4]
    } as const;

    const structData = new Struct(structOpts.structDef, structOpts.pack) as any;

    let totalPushed = 0;
    let lastLogTime = performance.now();
    let opsBeforeTimeCheck = 0;
    let testCounter = 0;
    let spinCount = 0;

    while (true) {
        structData.x = testCounter;

        structData.set_data(0, testCounter);
        structData.set_data(1, (testCounter + 1) & 0xFF);
        structData.set_data(2, (testCounter + 2) & 0xFF);
        structData.set_data(3, (testCounter + 3) & 0xFF);

        if (queue.push(structData)) {
            testCounter = (testCounter + 1) & 0xFF;
            totalPushed++;
            opsBeforeTimeCheck++;
            spinCount = 0;

            if (opsBeforeTimeCheck >= 50000) {
                opsBeforeTimeCheck = 0;
                const now = performance.now();
                if (now - lastLogTime >= 1000) {
                    console.log(`WRITER total pushed: ${totalPushed} elems/sec`);
                    totalPushed = 0;
                    lastLogTime = now;
                }
            }
        } else {
            spinCount++;
            if (spinCount > 2000) {
                for (let i = 0; i < 50; i++) { /* simple spin lock */ }
            }
        }
    }
}

function consume() {
    let globalPoppedCounter = 0;
    let lastLogTime = performance.now();
    let opsBeforeTimeCheck = 0;

    let expectedX = -1;
    let hasError = false;

    while (true) {
        const poppedCount = queue.popAll((item: any) => {
            const currentX = item.x;

            if (expectedX === -1) {
                expectedX = currentX;
            }

            const d0 = item.get_data(0);
            const d1 = item.get_data(1);
            const d2 = item.get_data(2);
            const d3 = item.get_data(3);

            if ((currentX !== expectedX ||
                d0 !== currentX ||
                d1 !== ((currentX + 1) & 0xFF) ||
                d2 !== ((currentX + 2) & 0xFF) ||
                d3 !== ((currentX + 3) & 0xFF)) && !hasError) {
                console.error(`ERROR data mismatch! Expected X: ${expectedX}, got X: ${currentX}, array: [${d0}, ${d1}, ${d2}, ${d3}]`);
                hasError = true;
            }

            expectedX = (currentX + 1) & 0xFF;
        });

        globalPoppedCounter += poppedCount;
        opsBeforeTimeCheck += poppedCount;

        if (opsBeforeTimeCheck >= 50000) {
            opsBeforeTimeCheck = 0;
            const now = performance.now();
            const elapsed = now - lastLogTime;

            if (elapsed >= 1000) {
                const itemsPerSecond = Math.round((globalPoppedCounter / elapsed) * 1000);
                console.log(`READER received items: ${itemsPerSecond} els/sec. Counters and arrays are same: ${hasError ? '❌ ' : '✅ '}`);

                globalPoppedCounter = 0;
                lastLogTime = now;
            }
        }
    }
}
