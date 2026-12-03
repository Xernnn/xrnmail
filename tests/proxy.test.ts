import { createServer, request, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startProxy, type Proxy } from '@main/proxy'

/** A web server on [host], noting each path it's asked for. */
async function webServer(host: string, port = 0): Promise<{ server: Server; port: number; hits: string[] }> {
  const hits: string[] = []
  const server = createServer((asked, answer) => {
    hits.push(asked.url ?? '')
    answer.writeHead(200, { 'Content-Type': 'image/png', 'X-Served-By': host }).end('png')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })
  return { server, port: (server.address() as AddressInfo).port, hits }
}

/** A plain-http fetch through the proxy, as Chromium asks for one. */
function fetchThrough(proxy: Proxy, url: string, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: '127.0.0.1', port: proxy.port, method, path: url, headers: { Host: URL.parse(url)?.host ?? 'pictures.example', 'Proxy-Connection': 'keep-alive' } }, (answer) => {
      let body = ''
      answer.setEncoding('utf8')
      answer.on('data', (part: string) => (body += part))
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, body }))
    })
    asked.on('error', reject)
    asked.end()
  })
}

/** A CONNECT through the proxy, as Chromium opens one for https, with a plain request sent down it. */
function tunnelThrough(proxy: Proxy, target: string): Promise<{ status: number; reply: string }> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: target })
    asked.on('connect', (answer, socket: Socket) => {
      if (answer.statusCode !== 200) {
        socket.destroy()
        return resolve({ status: answer.statusCode ?? 0, reply: '' })
      }
      let reply = ''
      socket.setEncoding('utf8')
      socket.on('data', (part: string) => (reply += part))
      socket.on('end', () => resolve({ status: 200, reply }))
      socket.write(`GET /tunnelled.png HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`)
    })
    asked.on('error', reject)
    asked.end()
  })
}

/** A name that answers [first] to its first lookup and [then] to every one after, as a name made to
 *  rebind does; each lookup is counted. */
function rebinding(first: string[], then: string[]): { addresses: (host: string) => Promise<string[]>; asked: string[] } {
  const asked: string[] = []
  return { asked, addresses: async (host) => (asked.push(host) === 1 ? first : then) }
}

const open: { close(): unknown }[] = []
afterEach(async () => {
  for (const one of open.splice(0)) await one.close()
})

describe('the proxy pictures are fetched through', () => {
  // A name was checked and then looked up again to be fetched: answering a public address the first
  // time and 127.0.0.1 the next got a request through to this laptop. 127.0.0.2 stands in for an
  // address on the internet here, 127.0.0.1 for this laptop.
  it('connects to the address it checked, never to what the name answers next', async () => {
    const internet = await webServer('127.0.0.2')
    const laptop = await webServer('127.0.0.1', internet.port)
    open.push(internet.server, laptop.server)
    const reachable = (address: string): boolean => address === '127.0.0.2'

    const plain = rebinding(['127.0.0.2'], ['127.0.0.1'])
    const proxy = await startProxy({ addresses: plain.addresses, reachable })
    open.push(proxy)
    expect(await fetchThrough(proxy, `http://pictures.example:${internet.port}/plain.png`)).toEqual({ status: 200, body: 'png' })
    expect(plain.asked).toEqual(['pictures.example'])

    const secure = rebinding(['127.0.0.2'], ['127.0.0.1'])
    const tunnelling = await startProxy({ addresses: secure.addresses, reachable })
    open.push(tunnelling)
    const tunnelled = await tunnelThrough(tunnelling, `pictures.example:${internet.port}`)
    expect(tunnelled.status).toBe(200)
    expect(tunnelled.reply).toContain('X-Served-By: 127.0.0.2')
    expect(secure.asked).toEqual(['pictures.example'])

    expect(internet.hits).toEqual(['/plain.png', '/tunnelled.png'])
    expect(laptop.hits).toEqual([])
  })

  it('reaches nothing on this laptop, the network it is on or the tailnet, by name or by address', async () => {
    const laptop = await webServer('127.0.0.1')
    open.push(laptop.server)
    const names: Record<string, string[]> = {
      'here.example': ['127.0.0.1'], 'router.example': ['192.168.1.1'], 'tailnet.example': ['100.101.102.103'],
      'split.example': ['203.0.113.9', '10.0.0.7'], 'six.example': ['::1'], 'nowhere.example': []
    }
    const proxy = await startProxy({ addresses: async (host) => names[host] ?? [] })
    open.push(proxy)
    for (const host of [...Object.keys(names), '127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '0.0.0.0']) {
      const target = `${host}:${laptop.port}`
      expect((await fetchThrough(proxy, `http://${target}/a.png`)).status, target).not.toBe(200)
      expect((await tunnelThrough(proxy, target)).status, target).not.toBe(200)
    }
    expect(laptop.hits).toEqual([])
  })

  it('only fetches, and only for what is handed to it as a proxy', async () => {
    const internet = await webServer('127.0.0.2')
    open.push(internet.server)
    const proxy = await startProxy({ addresses: async () => ['127.0.0.2'], reachable: (address) => address === '127.0.0.2' })
    open.push(proxy)
    expect((await fetchThrough(proxy, `http://pictures.example:${internet.port}/a.png`, 'POST')).status).toBe(403)
    expect((await fetchThrough(proxy, '/a.png')).status).toBe(400)
    expect((await fetchThrough(proxy, `ftp://pictures.example:${internet.port}/a.png`)).status).toBe(403)
    expect((await fetchThrough(proxy, `http://pictures.example:${internet.port}/a.png`, 'HEAD')).status).toBe(200)
    expect(internet.hits).toEqual(['/a.png'])
  })
})
