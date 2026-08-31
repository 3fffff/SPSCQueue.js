import { SPSC } from "../spsc.js"

let queue: SPSC

self.onmessage = (e) => {
    if (e.data.type === 'init') {
        queue = new SPSC(e.data.capacity, Uint32Array, e.data.buffer)
    }

    if (e.data.role == "producer")
        produce();
    else if (e.data.role == "consumer")
        consume();
}

function produce() {
    const array = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        array[i] = i;
    }

    let totalPushed = 0;
    let lastLogTime = performance.now();
    let opsBeforeTimeCheck = 0;


    while (true) {
        const pushed = queue.pushBatch(array, 256);

        if (pushed > 0) {
            totalPushed += pushed;
            opsBeforeTimeCheck += pushed;


            if (opsBeforeTimeCheck >= 50000) {
                const now = performance.now();
                if (now - lastLogTime >= 1000) {
                    console.log(`WRITER total pushed: ${totalPushed} elems/sec`);
                    totalPushed = 0;
                    opsBeforeTimeCheck = 0;
                    lastLogTime = now;
                }
            }
        } else {
            for (let i = 0; i < 200; i++) { /* Pause */ }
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
            const currentX = item;

            if (expectedX === -1) {
                expectedX = currentX;
            }

            if (currentX !== expectedX && !hasError) {
                console.error(`ERROR counters is not same! Expected: ${expectedX}, received: ${currentX}`);
                hasError = true;
            }


            expectedX = (currentX + 1) & 0xff;
        });

        globalPoppedCounter += poppedCount;
        opsBeforeTimeCheck += poppedCount;

        if (opsBeforeTimeCheck >= 50000) {
            const now = performance.now();
            const elapsed = now - lastLogTime;

            if (elapsed >= 1000) {
                const itemsPerSecond = Math.round((globalPoppedCounter / elapsed) * 1000);
                console.log(`READER received items: ${itemsPerSecond} els/sec. Counters are same: ${hasError ? '❌ ' : '✅ '}`);

                globalPoppedCounter = 0;
                opsBeforeTimeCheck = 0;
                lastLogTime = now;
            }
        }
    }
}
