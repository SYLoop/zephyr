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
