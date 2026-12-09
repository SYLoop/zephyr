// Maestro runScript: adds a signed waiting approval to the stub (test/ui/stub-server.js /__test/propose).
// Inputs: ID, and optional EXPIRES (seconds).
const id = Number(ID);
const signed = `[zephyr] approve #${id}: outgoing command\ncommand: "echo \\"안녕\\" > /tmp/x"\nthe agent says: "needed for the report"\n/ok ${id} · /ok ${id} once · /no ${id}`;
const body = { id, summary: 'echo to file', card: signed + ' · expires in 24 h', signed, class: 'outbound', kind: 'run' };
if (typeof EXPIRES !== 'undefined') body.expires_in_secs = Number(EXPIRES);
http.post('http://127.0.0.1:8790/__test/propose', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
