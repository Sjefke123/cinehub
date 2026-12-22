import { server } from './app.js';
import { setting, get, run, now, log } from './db.js';
import { sync, configured } from './tmdb.js';
import { openSync } from './open.js';
import { importChannels } from './channels.js';
import { importCalendar } from './extra.js';
import { enabled } from './adapters.js';
import { clearPages } from './catalog.js';
import { checkAll } from './media.js';
import { backup } from './admin.js';

const port = +process.env.PORT || 8080;
server.listen(port, () => console.log(`${setting('site_name')} is running at http://localhost:${port}`));

// Scheduled work: catalogue sync, link checks, daily backup and log rotation.
async function maintenance() {
  try {
    const last = key => +get('SELECT body FROM cache WHERE key=?', `job:${key}`)?.body || 0;
    const due = async (key, hours, fn) => {
      if (now() - last(key) < hours * 3600e3) return;
      await fn();
      run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', `job:${key}`, String(now()), now() + 400 * 864e5);
    };
    await due('backup', 24, backup);
    await due('links', 12, checkAll);
    await due('channels', 24, async () => { if (enabled('channels') && await importChannels()) clearPages(); });
    await due('calendar', 24, () => importCalendar());
    await due('open', 7 * 24, openSync);
    if (configured()) await due('sync', +setting('sync_hours') || 24, sync);
    run('DELETE FROM logs WHERE at<?', now() - 30 * 864e5);
  } catch (e) { log('error', 'jobs', e.message); }
}
setTimeout(maintenance, 3000);
setInterval(maintenance, 10 * 60e3);
