jest.mock('react-native', () => ({ AppState: { currentState: 'active' } }));
import { Client, checkHost, cleanHost } from '../src/api';

describe('host shape, checked before anything is fetched', () => {
  it('takes tailnet names, IPs with a port, localhost, and pasted URLs', () => {
    for (const h of ['zephyr.tail1234.ts.net', 'HTTPS://Zephyr.Tail-1.ts.net/web', ' 127.0.0.1:7793 ', 'localhost:8080', '100.64.0.1']) {
      expect(checkHost(h)).toBeNull();
    }
    expect(cleanHost('https://Zephyr.ts.net/x')).toBe('zephyr.ts.net');
  });
  it('asks for an address when empty', () => {
    expect(checkHost('  ')).toBe('Enter the address of your zephyr.');
  });
  it('refuses spaces, odd characters, bare words and broken labels at once', () => {
    for (const h of ['my zephyr', 'zephyr', 'zephyr!.ts.net', 'a..b', '-a.ts.net', 'a.ts.net:', 'a_b.ts.net', 'zephyr://enrol?host=x']) {
      expect(checkHost(h)).toBe("That isn't an address. It looks like name.tailnet.ts.net");
    }
  });
});

describe('a request that never reaches the daemon', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });
  it('says which host could not be reached, not "Failed to fetch"', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(new Client('zephyr.tail1.ts.net').http('GET', '/api/push/key')).rejects.toEqual({
      message: "Can't reach zephyr.tail1.ts.net. Check the address and that Tailscale is on.",
    });
  });
});

describe('a server that answers, but not as zephyr', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });
  const answer = (status: number, body: string) => jest.fn().mockResolvedValue({ ok: status < 300, status, text: async () => body });
  it('names an HTML page as another server, not as unreachable', async () => {
    global.fetch = answer(404, '<!doctype html><title>Not Found</title>');
    await expect(new Client('nas.tail1.ts.net').http('POST', '/api/enrol/start', {})).rejects.toEqual({
      message: "nas.tail1.ts.net answered but isn't zephyr. Check the address.",
    });
  });
  it('reads a proxy error as zephyr not running behind it', async () => {
    global.fetch = answer(502, 'Bad Gateway');
    await expect(new Client('z.tail1.ts.net').http('GET', '/api/push/key')).rejects.toEqual({ message: 'z.tail1.ts.net answered 502. Is zephyr running there?' });
  });
  it("keeps zephyr's own replies: JSON, or an empty body", async () => {
    global.fetch = answer(401, '{"error":"sign in first"}');
    await expect(new Client('z.ts.net').http('GET', '/api/push/key')).resolves.toEqual({ ok: false, status: 401, body: { error: 'sign in first' } });
    global.fetch = answer(204, '');
    await expect(new Client('z.ts.net').http('DELETE', '/api/push', {})).resolves.toEqual({ ok: true, status: 204, body: {} });
  });
});

describe('a file sent from the phone, as the web app sends it', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });
  const answer = (status: number, body: string) => jest.fn().mockResolvedValue({ ok: status < 300, status, text: async () => body });
  it('sends the raw bytes with Origin and the encoded name, and returns the line', async () => {
    global.fetch = answer(200, '{"line":"[attached file: /home/zephyr/inbox/a b.pdf]"}');
    const body = new Blob(['%PDF']);
    await expect(new Client('z.tail1.ts.net').upload('a b/ü.pdf', body)).resolves.toBe('[attached file: /home/zephyr/inbox/a b.pdf]');
    expect(global.fetch).toHaveBeenCalledWith('https://z.tail1.ts.net/api/upload', {
      method: 'POST',
      headers: { Origin: 'https://z.tail1.ts.net', 'Content-Type': 'application/octet-stream', 'X-Zephyr-Name': 'a%20b%2F%C3%BC.pdf' },
      body,
    });
  });
  it("says zephyr's refusal, or a proxy with no zephyr behind it", async () => {
    global.fetch = answer(413, '{"error":"the file is over 25 MB"}');
    await expect(new Client('z.ts.net').upload('big.mov', new Blob([]))).rejects.toEqual({ message: 'the file is over 25 MB' });
    global.fetch = answer(502, 'Bad Gateway');
    await expect(new Client('z.ts.net').upload('x', new Blob([]))).rejects.toEqual({ message: 'z.ts.net answered 502. Is zephyr running there?' });
  });
});
