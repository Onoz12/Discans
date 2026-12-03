import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const require = createRequire(import.meta.url)
const defaultExecutable = require('electron')
const appPath = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd()
const executable = process.argv[2] ? appPath : defaultExecutable
const timeoutMs = 10_000
const outputLimit = 64 * 1024
const fatalOutputPatterns = [
  /uncaught exception/i,
  /uncaught error/i,
  /unhandled promise rejection/i,
  /syntaxerror:/i,
  /err_module_not_found/i,
  /cannot find (?:package|module)/i
]

function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Could not allocate a local debug port.'))
        return
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)))
    })
  })
}

function appendOutput(current, chunk) {
  return `${current}${chunk.toString()}`.slice(-outputLimit)
}

async function waitForWindow(port, child, getOutput) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const output = getOutput()
    if (fatalOutputPatterns.some((pattern) => pattern.test(output))) {
      throw new Error(`Electron reported a main-process startup error.\n${output}`)
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Electron exited before opening a window.\n${output}`)
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(750)
      })
      if (response.ok) {
        const targets = await response.json()
        const page = targets.find(
          (target) =>
            target.type === 'page' &&
            target.title === 'Discans' &&
            target.url.endsWith('/renderer/index.html')
        )
        if (page) return
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`The Discans window did not load within ${timeoutMs / 1000} seconds.\n${getOutput()}`)
}

async function removeTemporaryDirectory(directory) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true })
      return
    } catch (error) {
      if (!['EBUSY', 'EPERM'].includes(error?.code) || attempt === 7) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

async function main() {
  const port = await getAvailablePort()
  const userDataPath = await mkdtemp(path.join(os.tmpdir(), 'discans-smoke-'))
  const args = [
    ...(process.argv[2] ? [] : [appPath]),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataPath}`
  ]
  let output = ''
  const child = spawn(executable, args, {
    cwd: process.cwd(),
    windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const collectOutput = (chunk) => {
    output = appendOutput(output, chunk)
  }
  child.stdout.on('data', collectOutput)
  child.stderr.on('data', collectOutput)

  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })
    await waitForWindow(port, child, () => output)
    console.log(`Smoke test passed: the Discans window loaded within ${timeoutMs / 1000} seconds.`)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 2_000))
      ])
    }
    await removeTemporaryDirectory(userDataPath)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
