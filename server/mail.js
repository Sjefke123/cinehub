// Minimal SMTP client (implicit TLS on 465, STARTTLS otherwise) for password-reset mail.
import net from 'node:net';
import tls from 'node:tls';
import { setting } from './db.js';

export const mailConfigured = () => !!(setting('smtp_host') && setting('smtp_from'));

export async function sendMail(to, subject, text) {
  const host = setting('smtp_host'), port = +setting('smtp_port') || 465, from = setting('smtp_from').replace(/[\r\n<>]/g, '');
  const insecure = process.env.SMTP_INSECURE === '1'; // only for local test servers
  let socket = await new Promise((ok, bad) => {
    const s = port === 465 && !insecure ? tls.connect({ host, port, servername: host }, () => ok(s)) : net.connect({ host, port }, () => ok(s));
    s.once('error', bad);
  });
  let buffer = '', waiter = null;
  const attach = s => {
    s.setTimeout(15000, () => s.destroy(new Error('SMTP timeout')));
    s.on('data', d => { buffer += d; pump(); });
    s.on('error', e => waiter?.bad(e));
    s.on('close', () => waiter?.bad(new Error('SMTP connection closed')));
  };
  const pump = () => {
    const m = buffer.match(/^(?:\d{3}-.*\r\n)*(\d{3}) .*\r\n/);
    if (m && waiter) { buffer = buffer.slice(m[0].length); const w = waiter; waiter = null; w.ok({ code: +m[1], text: m[0] }); }
  };
  const reply = () => new Promise((ok, bad) => { waiter = { ok, bad }; pump(); });
  const cmd = async (line, expect) => {
    if (line !== null) socket.write(line + '\r\n');
    const r = await reply();
    if (Math.floor(r.code / 100) !== expect) throw new Error(`SMTP error ${r.code}`);
    return r;
  };
  attach(socket);
  try {
    await cmd(null, 2);
    let hello = await cmd('EHLO localhost', 2);
    if (port !== 465 && !insecure) {
      if (!/STARTTLS/i.test(hello.text)) throw new Error('SMTP server does not offer STARTTLS');
      await cmd('STARTTLS', 2);
      socket.removeAllListeners('data'); socket.removeAllListeners('close');
      socket = await new Promise((ok, bad) => { const s = tls.connect({ socket, servername: host }, () => ok(s)); s.once('error', bad); });
      attach(socket);
      await cmd('EHLO localhost', 2);
    }
    if (setting('smtp_user')) await cmd('AUTH PLAIN ' + Buffer.from(`\0${setting('smtp_user')}\0${setting('smtp_pass')}`).toString('base64'), 2);
    await cmd(`MAIL FROM:<${from}>`, 2);
    await cmd(`RCPT TO:<${to}>`, 2);
    await cmd('DATA', 3);
    const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    await cmd(`From: <${from}>\r\nTo: <${to}>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n.`, 2);
    socket.write('QUIT\r\n');
  } finally { socket.end(); }
}
