// @vitest-environment node
import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { decodeBase64, fetchSubscription, parseProfileInput, subscriptionUsage } from '../server/singboxLinks.mjs'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const b64url = (s: string) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The one profile a single link gives, failing loudly when it gave errors instead. */
function one(link: string) {
  const r = parseProfileInput(link)
  expect(r.errors).toEqual([])
  expect(r.profiles).toHaveLength(1)
  return r.profiles[0]
}

/** The one error a single link gives. */
function refused(link: string) {
  const r = parseProfileInput(link)
  expect(r.profiles).toEqual([])
  expect(r.errors).toHaveLength(1)
  return r.errors[0]
}

describe('vless', () => {
  it('reads REALITY with the vision flow, its name from the fragment', () => {
    const p = one('vless://d342d11e-d424-4583-b36e-524ab1f0afa4@203.0.113.10:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw&sid=6ba85179e30d4fc2&spx=%2F&type=tcp&headerType=none#%F0%9F%87%A9%F0%9F%87%AA%20Germany%20Reality')
    expect(p.name).toBe('🇩🇪 Germany Reality')
    expect(p.protocol).toBe('vless')
    expect(p.outbound).toEqual({
      type: 'vless',
      server: '203.0.113.10',
      server_port: 443,
      uuid: 'd342d11e-d424-4583-b36e-524ab1f0afa4',
      flow: 'xtls-rprx-vision',
      tls: {
        enabled: true,
        server_name: 'www.microsoft.com',
        reality: { enabled: true, public_key: 'Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw', short_id: '6ba85179e30d4fc2' },
        utls: { enabled: true, fingerprint: 'chrome' },
      },
    })
  })

  it('gives REALITY a fingerprint when the link has none (sing-box needs uTLS for it)', () => {
    const p = one('vless://id@r.example.com:443?security=reality&sni=a.example.com&pbk=KEY')
    expect(p.outbound.tls.utls).toEqual({ enabled: true, fingerprint: 'chrome' })
    expect(p.outbound.tls.reality).toEqual({ enabled: true, public_key: 'KEY' })
  })

  it('refuses REALITY without the public key', () => {
    expect(refused('vless://id@r.example.com:443?security=reality&sni=a.example.com')).toMatch(/public key/)
  })

  it('reads WebSocket over TLS, with early data from the path, ALPN and a fingerprint', () => {
    const p = one('vless://0d8a9e47-7a36-4a1c-b8c1-6a5a3d7d1e11@cdn.example.com:443?encryption=none&security=tls&sni=edge.example.com&alpn=h2%2Chttp%2F1.1&fp=firefox&type=ws&host=edge.example.com&path=%2Fvless-ws%3Fed%3D2048#WS')
    expect(p.outbound.tls).toEqual({ enabled: true, server_name: 'edge.example.com', alpn: ['h2', 'http/1.1'], utls: { enabled: true, fingerprint: 'firefox' } })
    expect(p.outbound.transport).toEqual({
      type: 'ws',
      path: '/vless-ws',
      headers: { Host: 'edge.example.com' },
      max_early_data: 2048,
      early_data_header_name: 'Sec-WebSocket-Protocol',
    })
  })

  it('keeps the rest of a WebSocket path\'s query', () => {
    const p = one('vless://id@h.example.com:443?security=tls&type=ws&path=%2Fws%3Fkey%3Dv%26ed%3D1024')
    expect(p.outbound.transport).toMatchObject({ path: '/ws?key=v', max_early_data: 1024 })
  })

  it('reads gRPC to an IPv6 server', () => {
    const p = one('vless://id@[2001:db8::1]:8443?security=tls&type=grpc&serviceName=grpc-svc&mode=gun&sni=g.example.com#gRPC%20v6')
    expect(p.name).toBe('gRPC v6')
    expect(p.outbound).toMatchObject({ server: '2001:db8::1', server_port: 8443, transport: { type: 'grpc', service_name: 'grpc-svc' }, tls: { server_name: 'g.example.com' } })
  })

  it('reads h2 and httpupgrade transports, and insecure TLS', () => {
    expect(one('vless://id@h.example.com:443?security=tls&type=h2&host=a.example.com%2Cb.example.com&path=%2Fh2&allowInsecure=1').outbound)
      .toMatchObject({ transport: { type: 'http', host: ['a.example.com', 'b.example.com'], path: '/h2' }, tls: { insecure: true } })
    expect(one('vless://id@h.example.com:80?type=httpupgrade&host=up.example.com&path=%2Fup').outbound)
      .toMatchObject({ transport: { type: 'httpupgrade', host: 'up.example.com', path: '/up' } })
  })

  it('names a profile after its kind and server when the link gives no name', () => {
    expect(one('vless://id@h.example.com:2053?security=tls').name).toBe('VLESS h.example.com:2053')
  })

  it('takes Xray\'s udp443 vision flow as the vision flow', () => {
    expect(one('vless://id@h.example.com:443?security=tls&flow=xtls-rprx-vision-udp443').outbound.flow).toBe('xtls-rprx-vision')
  })

  it('refuses what neither sing-box nor Xray can do, naming the server but not the user id', () => {
    const flow = refused('vless://secret-id@h.example.com:443?security=tls&flow=xtls-rprx-direct')
    expect(flow).toMatch(/only xtls-rprx-vision/)
    expect(flow).toMatch(/h\.example\.com/)
    expect(flow).not.toMatch(/secret-id/)
    expect(refused('vless://id@h.example.com:443?type=quantum')).toMatch(/neither sing-box nor Xray/)
  })
})

describe('what only Xray can do', () => {
  it('makes an XHTTP link over REALITY an Xray profile, extra settings and all', () => {
    const p = one('vless://uuid-1@203.0.113.7:443?encryption=none&security=reality&sni=www.example.com&fp=firefox&pbk=PUB&sid=ab12&spx=%2F&type=xhttp&path=%2Fxh&mode=packet-up&host=cdn.example.com&extra=%7B%22xPaddingBytes%22%3A%22100-1000%22%7D#My%20XHTTP')
    expect(p).toMatchObject({ name: 'My XHTTP', protocol: 'vless', engine: 'xray' })
    expect(p.outbound).toEqual({
      protocol: 'vless',
      settings: { address: '203.0.113.7', port: 443, id: 'uuid-1', encryption: 'none' },
      streamSettings: {
        network: 'xhttp',
        security: 'reality',
        realitySettings: { publicKey: 'PUB', fingerprint: 'firefox', serverName: 'www.example.com', shortId: 'ab12', spiderX: '/' },
        xhttpSettings: { path: '/xh', mode: 'packet-up', host: 'cdn.example.com', extra: { xPaddingBytes: '100-1000' } },
      },
    })
  })

  it('takes SplitHTTP as XHTTP, and keeps a Vision flow and TLS', () => {
    const p = one('vless://id@h.example.com:443?security=tls&sni=s.example&alpn=h2,http%2F1.1&type=splithttp&path=/sp&flow=xtls-rprx-vision')
    expect(p.engine).toBe('xray')
    expect(p.name).toBe('VLESS h.example.com:443')
    expect(p.outbound.settings).toEqual({ address: 'h.example.com', port: 443, id: 'id', encryption: 'none', flow: 'xtls-rprx-vision' })
    expect(p.outbound.streamSettings).toEqual({
      network: 'xhttp',
      security: 'tls',
      tlsSettings: { serverName: 's.example', alpn: ['h2', 'http/1.1'] },
      xhttpSettings: { path: '/sp', mode: 'auto' },
    })
  })

  it('hands TCP with an HTTP header, mKCP and VLESS encryption to Xray', () => {
    expect(one('vless://id@h.example.com:443?security=tls&type=tcp&headerType=http&host=a.example,b.example&path=/x').outbound.streamSettings).toEqual({
      network: 'tcp',
      security: 'tls',
      tlsSettings: {},
      tcpSettings: { header: { type: 'http', request: { path: ['/x'], headers: { Host: ['a.example', 'b.example'] } } } },
    })
    expect(one('vless://id@10.0.0.5:4000?type=kcp&headerType=wechat-video&seed=s3').outbound.streamSettings).toEqual({
      network: 'kcp',
      security: 'none',
      kcpSettings: { header: { type: 'wechat-video' }, seed: 's3' },
    })
    expect(one('vless://id@h.example.com:443?encryption=mlkem768x25519plus.native.0rtt.abc').outbound.settings.encryption)
      .toBe('mlkem768x25519plus.native.0rtt.abc')
  })

  it('says Xray won\'t send VLESS in the clear to a public server, before it ever gets there', () => {
    expect(refused('vless://secret@h.example.com:80?type=kcp')).toMatch(/without TLS, REALITY or VLESS encryption/)
    expect(one('vless://id@192.168.1.2:80?type=kcp').engine).toBe('xray')
  })

  it('does the same for trojan and vmess links', () => {
    const t = one('trojan://pw@h.example.com:443?type=xhttp&path=/t#T')
    expect(t).toMatchObject({ name: 'T', protocol: 'trojan', engine: 'xray' })
    expect(t.outbound.settings).toEqual({ address: 'h.example.com', port: 443, password: 'pw' })
    expect(t.outbound.streamSettings).toMatchObject({ network: 'xhttp', security: 'tls' })
    const v = one(`vmess://${b64(JSON.stringify({ v: '2', ps: 'VM', add: 'h.example.com', port: '8443', id: 'vid', net: 'xhttp', path: '/v', host: 'cdn.example', tls: 'tls', sni: 'sni.example' }))}`)
    expect(v).toMatchObject({ name: 'VM', protocol: 'vmess', engine: 'xray' })
    expect(v.outbound.settings).toEqual({ address: 'h.example.com', port: 8443, id: 'vid', security: 'auto' })
    expect(v.outbound.streamSettings).toEqual({
      network: 'xhttp',
      security: 'tls',
      tlsSettings: { serverName: 'sni.example' },
      xhttpSettings: { path: '/v', mode: 'auto', host: 'cdn.example' },
    })
  })

  it('leaves what sing-box can do to sing-box', () => {
    const p = one('vless://id@h.example.com:443?security=tls&type=ws&path=/ws')
    expect(p.engine).toBeUndefined()
    expect(p.outbound.type).toBe('vless')
  })

  it('says when XHTTP\'s extra settings are not JSON', () => {
    expect(refused('vless://id@h.example.com:443?type=xhttp&extra=%7Bnope')).toMatch(/not JSON/)
  })

  it('takes Xray JSON outbounds as Xray profiles, the older vnext/servers form flattened as Xray 26 wants', () => {
    const r = parseProfileInput(JSON.stringify({ outbounds: [
      { protocol: 'vless', tag: 'mine', settings: { vnext: [{ address: 'h', port: 443, users: [{ id: 'x', encryption: 'none' }] }] }, streamSettings: { network: 'xhttp' } },
      { protocol: 'trojan', tag: 'tj', settings: { servers: [{ address: 't', port: 443, password: 'p' }] } },
      { protocol: 'vless', tag: 'flat', settings: { address: 'f', port: 443, id: 'y', encryption: 'none' } },
      { protocol: 'freedom', tag: 'direct' },
      { protocol: 'blackhole', tag: 'block' },
    ] }))
    expect(r.errors).toEqual([])
    expect(r.profiles).toEqual([
      { name: 'mine', protocol: 'vless', engine: 'xray', outbound: { protocol: 'vless', settings: { address: 'h', port: 443, id: 'x', encryption: 'none' }, streamSettings: { network: 'xhttp' } } },
      { name: 'tj', protocol: 'trojan', engine: 'xray', outbound: { protocol: 'trojan', settings: { address: 't', port: 443, password: 'p' } } },
      { name: 'flat', protocol: 'vless', engine: 'xray', outbound: { protocol: 'vless', settings: { address: 'f', port: 443, id: 'y', encryption: 'none' } } },
    ])
  })
})

describe('vmess', () => {
  it('reads v2rayN\'s base64 JSON: WebSocket over TLS, the host as SNI when it gives none', () => {
    const link = `vmess://${b64(JSON.stringify({ v: '2', ps: 'JP VMess', add: 'vm.example.com', port: '443', id: 'b831381d-6324-4d53-ad4f-8cda48b30811', aid: '0', scy: 'auto', net: 'ws', type: 'none', host: 'vm-host.example.com', path: '/ray', tls: 'tls', sni: '', alpn: '', fp: 'chrome' }))}`
    const p = one(link)
    expect(p.name).toBe('JP VMess')
    expect(p.outbound).toEqual({
      type: 'vmess',
      server: 'vm.example.com',
      server_port: 443,
      uuid: 'b831381d-6324-4d53-ad4f-8cda48b30811',
      security: 'auto',
      alter_id: 0,
      tls: { enabled: true, server_name: 'vm-host.example.com', utls: { enabled: true, fingerprint: 'chrome' } },
      transport: { type: 'ws', path: '/ray', headers: { Host: 'vm-host.example.com' } },
    })
  })

  it('reads gRPC without TLS, an alter id, and URL-safe unpadded base64', () => {
    const link = `vmess://${b64url(JSON.stringify({ v: 2, ps: '', add: '198.51.100.2', port: 8080, id: 'id', aid: 64, scy: 'aes-128-gcm', net: 'grpc', path: 'svc' }))}`
    const p = one(link)
    expect(p.name).toBe('VMess 198.51.100.2:8080')
    expect(p.outbound).toMatchObject({ alter_id: 64, security: 'aes-128-gcm', transport: { type: 'grpc', service_name: 'svc' } })
    expect(p.outbound.tls).toBeUndefined()
  })

  it('refuses one that is not base64 JSON', () => {
    expect(refused('vmess://not-json-at-all')).toMatch(/v2rayN/)
  })
})

describe('trojan', () => {
  it('reads WebSocket with a percent-encoded password and insecure TLS', () => {
    const p = one('trojan://p%40ss%3Aword@tj.example.com:443?security=tls&sni=tj.example.com&type=ws&host=tj.example.com&path=%2Ftrojan&allowInsecure=1#Trojan%20WS')
    expect(p.outbound).toEqual({
      type: 'trojan',
      server: 'tj.example.com',
      server_port: 443,
      password: 'p@ss:word',
      tls: { enabled: true, server_name: 'tj.example.com', insecure: true },
      transport: { type: 'ws', path: '/trojan', headers: { Host: 'tj.example.com' } },
    })
  })

  it('uses TLS when the link doesn\'t say, and not with security=none', () => {
    expect(one('trojan://secret@1.2.3.4:443#t').outbound.tls).toEqual({ enabled: true })
    expect(one('trojan://secret@1.2.3.4:80?security=none').outbound.tls).toBeUndefined()
  })
})

describe('shadowsocks', () => {
  it('reads SIP002 with base64url user info and the obfs plugin', () => {
    const p = one(`ss://${b64url('chacha20-ietf-poly1305:pass word')}@198.51.100.7:8388/?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dwww.bing.com#SS%20obfs`)
    expect(p.name).toBe('SS obfs')
    expect(p.outbound).toEqual({
      type: 'shadowsocks',
      server: '198.51.100.7',
      server_port: 8388,
      method: 'chacha20-ietf-poly1305',
      password: 'pass word',
      plugin: 'obfs-local',
      plugin_opts: 'obfs=http;obfs-host=www.bing.com',
    })
  })

  it('reads a 2022 cipher with its key percent-encoded, + and / kept', () => {
    const p = one('ss://2022-blake3-aes-256-gcm:YctPZ6U7xPPcU%2Bgp3u%2BrlTUobCa8d8Z8%2FDdgO6iR4%2Bk%3D@ss.example.com:443#2022')
    expect(p.outbound).toMatchObject({ method: '2022-blake3-aes-256-gcm', password: 'YctPZ6U7xPPcU+gp3u+rlTUobCa8d8Z8/DdgO6iR4+k=' })
  })

  it('reads the older all-base64 form', () => {
    const p = one(`ss://${b64('aes-256-gcm:se@cret@10.0.0.1:8388')}#Legacy`)
    expect(p.name).toBe('Legacy')
    expect(p.outbound).toMatchObject({ server: '10.0.0.1', server_port: 8388, method: 'aes-256-gcm', password: 'se@cret' })
  })

  it('reads v2ray-plugin, calls simple-obfs obfs-local, and refuses other plugins', () => {
    expect(one(`ss://${b64url('aes-128-gcm:x')}@h.example.com:443?plugin=v2ray-plugin%3Bmode%3Dwebsocket%3Btls%3Bhost%3Dh.example.com`).outbound)
      .toMatchObject({ plugin: 'v2ray-plugin', plugin_opts: 'mode=websocket;tls;host=h.example.com' })
    expect(one(`ss://${b64url('aes-128-gcm:x')}@h.example.com:443?plugin=simple-obfs%3Bobfs%3Dtls`).outbound.plugin).toBe('obfs-local')
    expect(refused(`ss://${b64url('aes-128-gcm:x')}@h.example.com:443?plugin=kcptun`)).toMatch(/kcptun/)
  })
})

describe('hysteria2', () => {
  it('reads salamander obfuscation, SNI and insecure', () => {
    const p = one('hysteria2://letmein@hy2.example.com:443/?sni=real.example.com&insecure=1&obfs=salamander&obfs-password=gawrgura#HY2')
    expect(p.outbound).toEqual({
      type: 'hysteria2',
      server: 'hy2.example.com',
      server_port: 443,
      password: 'letmein',
      obfs: { type: 'salamander', password: 'gawrgura' },
      tls: { enabled: true, server_name: 'real.example.com', insecure: true },
    })
  })

  it('reads hy2://, user:pass auth, port hopping and speeds', () => {
    const p = one('hy2://user:pass@hy2.example.com:443,20000-30000?sni=x.example.com&up=50&down=200%20mbps&hop_interval=30')
    expect(p.outbound).toMatchObject({
      server_port: 443,
      server_ports: ['443:443', '20000:30000'],
      hop_interval: '30s',
      password: 'user:pass',
      up_mbps: 50,
      down_mbps: 200,
    })
  })

  it('refuses an obfuscation sing-box lacks', () => {
    expect(refused('hysteria2://x@h.example.com:443?obfs=xplus')).toMatch(/salamander/)
  })
})

describe('hysteria', () => {
  it('reads its URI with speeds, auth, xplus obfuscation and its own ALPN', () => {
    const p = one('hysteria://hy.example.com:36712?protocol=udp&auth=secret&peer=sni.example.com&insecure=1&upmbps=30&downmbps=100&alpn=hysteria&obfs=xplus&obfsParam=obfskey#HY1')
    expect(p.outbound).toEqual({
      type: 'hysteria',
      server: 'hy.example.com',
      server_port: 36712,
      up_mbps: 30,
      down_mbps: 100,
      auth_str: 'secret',
      obfs: 'obfskey',
      tls: { enabled: true, server_name: 'sni.example.com', insecure: true, alpn: ['hysteria'] },
    })
  })

  it('gives speeds and ALPN when the link has none, and refuses faketcp', () => {
    expect(one('hysteria://h.example.com:443').outbound).toMatchObject({ up_mbps: 10, down_mbps: 50, tls: { alpn: ['hysteria'] } })
    expect(refused('hysteria://h.example.com:443?protocol=faketcp')).toMatch(/faketcp/)
  })
})

describe('tuic', () => {
  it('reads congestion control, ALPN, relay mode and insecure', () => {
    const p = one('tuic://8f3d0b2a-7f58-4e7f-9d10-3a1c2b4e5f60:pa%24%24@tuic.example.com:443?congestion_control=bbr&alpn=h3%2Cspdy%2F3.1&sni=tuic.example.com&udp_relay_mode=quic&allow_insecure=1&disable_sni=1#TUIC')
    expect(p.outbound).toEqual({
      type: 'tuic',
      server: 'tuic.example.com',
      server_port: 443,
      uuid: '8f3d0b2a-7f58-4e7f-9d10-3a1c2b4e5f60',
      password: 'pa$$',
      congestion_control: 'bbr',
      udp_relay_mode: 'quic',
      tls: { enabled: true, server_name: 'tuic.example.com', insecure: true, alpn: ['h3', 'spdy/3.1'], disable_sni: true },
    })
  })

  it('speaks h3 when the link gives no ALPN', () => {
    expect(one('tuic://id:pw@t.example.com:443').outbound.tls.alpn).toEqual(['h3'])
  })
})

describe('wireguard', () => {
  it('reads a WARP-style link into a sing-box endpoint', () => {
    const p = one('wireguard://cHJpdmF0ZWtleQ%3D%3D@162.159.192.1:2408?publickey=bmXOC%2BF1FxEMF9dyiK2H5%2F1SUtzH0JuVo51h2wPfgyo%3D&address=172.16.0.2%2F32%2C2606%3A4700%3A110%3A8a36%3A%3A1&reserved=78%2C135%2C76&mtu=1280#WARP')
    expect(p.outbound).toEqual({
      type: 'wireguard',
      address: ['172.16.0.2/32', '2606:4700:110:8a36::1/128'],
      private_key: 'cHJpdmF0ZWtleQ==',
      mtu: 1280,
      peers: [{ address: '162.159.192.1', port: 2408, public_key: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', allowed_ips: ['0.0.0.0/0', '::/0'], reserved: [78, 135, 76] }],
    })
  })

  it('reads wg://, base64 reserved bytes and a pre-shared key', () => {
    const p = one(`wg://key@wg.example.com:51820?public_key=PUB&ip=10.7.0.2&reserved=${Buffer.from([1, 2, 3]).toString('base64')}&presharedkey=PSK`)
    expect(p.outbound.peers[0]).toMatchObject({ reserved: [1, 2, 3], pre_shared_key: 'PSK' })
    expect(p.outbound.address).toEqual(['10.7.0.2/32'])
  })

  it('refuses one without an interface address or a peer key', () => {
    expect(refused('wireguard://key@wg.example.com:51820?publickey=PUB')).toMatch(/interface address/)
    expect(refused('wireguard://key@wg.example.com:51820?address=10.0.0.2')).toMatch(/peer public key/)
  })
})

describe('socks and http', () => {
  it('reads SOCKS5 with percent-encoded credentials', () => {
    expect(one('socks5://user%40mail:p%3Ass@127.0.0.1:1080#local').outbound)
      .toEqual({ type: 'socks', server: '127.0.0.1', server_port: 1080, version: '5', username: 'user@mail', password: 'p:ss' })
  })

  it('reads v2rayN\'s socks links, with base64 credentials, and SOCKS4', () => {
    expect(one(`socks://${b64('user:pass')}@10.1.1.1:1080#s`).outbound).toMatchObject({ username: 'user', password: 'pass', version: '5' })
    expect(one('socks4://10.1.1.1:1080').outbound).toMatchObject({ version: '4' })
    expect(one('socks4a://10.1.1.1').outbound).toMatchObject({ version: '4a', server_port: 1080 })
  })

  it('reads HTTP and HTTPS proxies', () => {
    expect(one('http://bob:secret@proxy.example.com:3128').outbound)
      .toEqual({ type: 'http', server: 'proxy.example.com', server_port: 3128, username: 'bob', password: 'secret' })
    expect(one('https://proxy.example.com:8443/').outbound)
      .toEqual({ type: 'http', server: 'proxy.example.com', server_port: 8443, tls: { enabled: true, server_name: 'proxy.example.com' } })
  })

  it('takes an http(s) address with a path or query for a subscription, not a proxy', () => {
    const r = parseProfileInput('https://provider.example.com/api/v1/client/subscribe?token=abc')
    expect(r).toEqual({ profiles: [], errors: [], subscriptions: ['https://provider.example.com/api/v1/client/subscribe?token=abc'] })
  })
})

describe('what was pasted', () => {
  it('reads a base64 subscription body, numbering its errors by entry', () => {
    const body = b64([
      'trojan://a@t1.example.com:443#One',
      'nonsense://x',
      `ss://${b64url('aes-128-gcm:pw')}@s.example.com:8388#Two`,
    ].join('\r\n'))
    const r = parseProfileInput(body)
    expect(r.profiles.map(p => p.name)).toEqual(['One', 'Two'])
    expect(r.errors).toEqual(['Entry 2, nonsense link to x: nonsense:// links are not something playhound can read'])
  })

  it('skips blank and comment lines, and splits links pasted on one line', () => {
    const r = parseProfileInput('# my servers\n\n  trojan://a@t1.example.com:443#A trojan://b@t2.example.com:443#B  \n// done')
    expect(r.errors).toEqual([])
    expect(r.profiles.map(p => p.outbound.server)).toEqual(['t1.example.com', 't2.example.com'])
  })

  it('keeps reading after a bad line, and says which line and why', () => {
    const r = parseProfileInput('trojan://a@t.example.com:abc\nnot a link\nsocks5://h.example.com:1080')
    expect(r.profiles).toHaveLength(1)
    expect(r.errors).toEqual([
      'Line 1, trojan link to t.example.com: "abc" is not a port',
      'Line 2, not a link: it is not a link',
    ])
  })

  it('says a Clash profile is not something it reads', () => {
    expect(parseProfileInput('proxies:\n  - name: a\n    type: ss').errors[0]).toMatch(/Clash/)
  })

  it('returns nothing for nothing, and never throws', () => {
    expect(parseProfileInput('')).toEqual({ profiles: [], errors: [], subscriptions: [] })
    expect(parseProfileInput(undefined as any)).toEqual({ profiles: [], errors: [], subscriptions: [] })
    for (const junk of ['://', 'vless://', 'ss://', 'vmess://', 'hy2://@:', 'wg://@', 'tuic://:@x', 'ss://@@@', '%%%', '{"a":', '[1,2]'])
      expect(() => parseProfileInput(junk)).not.toThrow()
  })
})

describe('sing-box JSON', () => {
  it('takes a config\'s proxies, by tag, and passes over the rest', () => {
    const config = {
      outbounds: [
        { type: 'selector', tag: 'select', outbounds: ['a'] },
        { type: 'urltest', tag: 'auto', outbounds: ['a'] },
        { type: 'vless', tag: 'a', server: 'a.example.com', server_port: 443, uuid: 'id' },
        { type: 'direct', tag: 'direct' },
        { type: 'block', tag: 'block' },
        { type: 'dns', tag: 'dns-out' },
        { type: 'wireguard', tag: 'old-wg', server: 'wg.example.com', server_port: 51820, local_address: ['10.0.0.2/32'], private_key: 'K', peer_public_key: 'P', reserved: [1, 2, 3], mtu: 1408 },
      ],
      endpoints: [{ type: 'wireguard', tag: 'new-wg', address: ['10.0.0.3/32'], private_key: 'K2', peers: [{ address: 'wg2.example.com', port: 51820, public_key: 'P2', allowed_ips: ['0.0.0.0/0'] }] }],
    }
    const r = parseProfileInput(JSON.stringify(config))
    expect(r.errors).toEqual([])
    expect(r.profiles.map(p => [p.name, p.protocol])).toEqual([['a', 'vless'], ['old-wg', 'wireguard'], ['new-wg', 'wireguard']])
    expect(r.profiles[0].outbound).toEqual({ type: 'vless', server: 'a.example.com', server_port: 443, uuid: 'id' })
    // The old WireGuard outbound comes back as an endpoint.
    expect(r.profiles[1].outbound).toEqual({
      type: 'wireguard',
      mtu: 1408,
      private_key: 'K',
      address: ['10.0.0.2/32'],
      peers: [{ address: 'wg.example.com', port: 51820, public_key: 'P', allowed_ips: ['0.0.0.0/0', '::/0'], reserved: [1, 2, 3] }],
    })
    expect(r.profiles[2].outbound.peers[0].address).toBe('wg2.example.com')
  })

  it('takes one outbound, or a list, and base64 of either', () => {
    expect(parseProfileInput('{"type":"socks","server":"h","server_port":1080}').profiles[0].name).toBe('SOCKS h:1080')
    expect(parseProfileInput('[{"type":"http","tag":"x","server":"h","server_port":80},{"type":"trojan","tag":"y","server":"t","server_port":443,"password":"p"}]').profiles.map(p => p.name)).toEqual(['x', 'y'])
    expect(parseProfileInput(b64('{"type":"socks","tag":"z","server":"h","server_port":1080}')).profiles[0].name).toBe('z')
  })

  it('says what is wrong with JSON it can\'t use', () => {
    expect(parseProfileInput('{"outbounds":[{"protocol":"vless","settings":{}}]}').errors[0]).toMatch(/names no server/)
    expect(parseProfileInput('{"outbounds":[{"protocol":"vless","settings":{"vnext":[{"address":"h"}]},"proxySettings":{"tag":"x"}}]}').errors[0]).toMatch(/chained/)
    expect(parseProfileInput('{"outbounds":[{"type":"shadowsocks","tag":"s","detour":"t"}]}').errors[0]).toMatch(/detour/)
    expect(parseProfileInput('{"outbounds":[{"type":"tun","tag":"t"}]}').errors[0]).toMatch(/not a proxy/)
    expect(parseProfileInput('{"hello":1}').errors[0]).toMatch(/neither/)
    expect(parseProfileInput('{"type":').errors[0]).toMatch(/JSON/)
  })
})

describe('decodeBase64', () => {
  it('reads standard and URL-safe base64, padded or not, and refuses what isn\'t text', () => {
    expect(decodeBase64(b64('héllo?>>'))).toBe('héllo?>>')
    expect(decodeBase64(b64url('héllo?>>'))).toBe('héllo?>>')
    expect(decodeBase64('aGVsbG8\n=')).toBe('hello')
    expect(decodeBase64('not base64!')).toBeNull()
    expect(decodeBase64(Buffer.from([0xFF, 0xFE, 0xFD]).toString('base64'))).toBeNull()
  })
})

describe('subscriptions', () => {
  const answer = (status: number, body: string, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    headers: new Headers(headers),
  })

  it('fetches with the caller\'s fetch, as v2rayN, and reads the usage header', async () => {
    const asked: any[] = []
    const fetchFn = async (url: string, init: any) => {
      asked.push([url, init.headers['User-Agent']])
      return answer(200, b64('trojan://a@t.example.com:443#T'), { 'Subscription-Userinfo': 'upload=1; download=2; total=1073741824; expire=1767225600' })
    }
    const r = await fetchSubscription('https://provider.example.com/sub/abc', fetchFn)
    expect(asked).toEqual([['https://provider.example.com/sub/abc', 'v2rayN/7.0']])
    expect(r.profiles.map(p => p.name)).toEqual(['T'])
    expect(r.usage).toEqual({ upload: 1, download: 2, total: 1073741824, expire: 1767225600 })
  })

  it('says what went wrong instead of throwing', async () => {
    expect((await fetchSubscription('https://p.example.com/s', async () => answer(403, 'no'))).errors).toEqual(['The subscription answered HTTP 403'])
    expect((await fetchSubscription('https://p.example.com/s', async () => { throw new Error('ECONNRESET') })).errors[0]).toMatch(/ECONNRESET/)
    expect((await fetchSubscription('https://p.example.com/s', async () => answer(200, ''))).errors).toEqual(['The subscription has no servers in it'])
    expect((await fetchSubscription('not a url', async () => answer(200, ''))).errors).toEqual(['That is not a subscription address'])
    expect((await fetchSubscription('ftp://p.example.com/s', async () => answer(200, ''))).errors[0]).toMatch(/http/)
  })

  it('reads the usage header, and nothing from a header that says nothing', () => {
    expect(subscriptionUsage('upload=10;download=20')).toEqual({ upload: 10, download: 20 })
    expect(subscriptionUsage('')).toBeUndefined()
    expect(subscriptionUsage('foo=bar')).toBeUndefined()
  })
})
