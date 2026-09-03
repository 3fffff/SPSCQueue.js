import Fastify, { FastifyReply } from 'fastify'
import fastifyStatic from '@fastify/static'
import * as fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fastifyCors from '@fastify/cors'

// Setup __dirname equivalent for ESM in TypeScript
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const parentDir = path.join(__dirname, '..')

console.log(parentDir)

const PORT = 3000;

// 1. Read SSL certificates for HTTPS configuration
const httpsOptions = {
    key: fs.readFileSync(path.join(__dirname, 'localhost-key.pem')),
    cert: fs.readFileSync(path.join(__dirname, 'localhost.pem')),
}

const fastify = Fastify({
    logger: true,
    https: httpsOptions
})

await fastify.register(fastifyCors, {
    origin: true,
    credentials: true,
});

fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Embedder-Policy', 'require-corp');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin'); 
})

fastify.register(fastifyStatic, {
    root: parentDir,
    wildcard: false,     
    cacheControl: false,  

    setHeaders: (reply: FastifyReply, pathname: string) => {
        if (pathname.endsWith('.js')) {
            reply.header('Content-Type', 'application/javascript; charset=utf-8')
        }
        console.log(`📤 Static: ${path.basename(pathname)}`)
    }

})

fastify.get('/SPSCQueue', async (request, reply) => {
    return reply.sendFile('testSPSCQueue.html')
})

fastify.get('/SPSC', async (request, reply) => {
    return reply.sendFile('test_spsc.html')
})


const start = async () => {
    try {
        await fastify.listen({ port: PORT, host: '0.0.0.0' })
        console.log(`✅ HTTPS Server: https://localhost:${PORT}`)
        console.log(`🔐 COOP/COEP enabled - SharedArrayBuffer should work`)
        console.log(`⚡ Fastify: High performance, fully schematized, and native type safety`)
    } catch (err) {
        fastify.log.error(err)
        process.exit(1)
    }
}

start()
