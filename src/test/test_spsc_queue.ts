import { SPSCQueue } from "../SPSCQueue.js";
import { Struct } from "../Struct.js";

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
    const structData = new Struct(structOpts.structDef, structOpts.pack) as any;

    let totalPushed = 0;
    let lastLogTime = performance.now();
    let opsBeforeTimeCheck = 0;

    let testCounter = 0;

    while (true) {
        structData.x = testCounter;
        // structData.y = 0;
        // structData.z = 0;
        // structData.w = 0;

        let spinCount = 0;

        // if (queue.waitForSpace(10)) {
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
        }
        spinCount++;
        if (spinCount > 2000) {
            for (let i = 0; i < 50; i++) { /* simple spin lock*/ }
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
            if (currentX !== expectedX && !hasError) {
                console.error(`ERROR counters is not same! Expected: ${expectedX}, received: ${currentX}`);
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
                console.log(`READER received items: ${itemsPerSecond} els/sec. Counters are same: ${hasError ? '❌ ' : '✅ '}`);

                globalPoppedCounter = 0;
                lastLogTime = now;
            }
        }
    }
}
