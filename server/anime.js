// Anime that its publishers put on YouTube themselves, for free. Every video was checked by hand:
// the channel, that it is the whole episode, its number, and that the publisher lets other sites play it.
import { get, all, run, log } from './db.js';
import { index, ENGLISH } from './catalog.js';
import { embeddable } from './external.js';

// TVmaze number of the series → season x episode → video. "full" is a whole season in one video.
export const EPISODES = {
  48450: { name: "Jujutsu Kaisen", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'LTjH5JdxtOA' } },
  60383: { name: "Blue Lock", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'l4NiLn3LIoM' } },
  42372: { name: "Dr. Stone", from: "Crunchyroll", audio: "English dub", videos: { '1x1': '5ILlar1UJ88' } },
  38390: { name: "That Time I Got Reincarnated as a Slime", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'aNJeqk_J6xY' } },
  53689: { name: "Tokyo Revengers", from: "Crunchyroll", audio: "English dub", videos: { '1x1': '8FiC6DLIzqQ' } },
  40140: { name: "The Rising of the Shield Hero", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'CXsebXvLvkU', '2x1': '0APqHPwZf-M' } },
  14459: { name: "Re:ZERO -Starting Life in Another World-", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'x2TkEePukIQ' } },
  10772: { name: "Konosuba - God's Blessing on This Wonderful World!", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'N0bbR6gvGEk' } },
  59412: { name: "My Dress-Up Darling", from: "Crunchyroll", audio: "Japanese and English", videos: { '1x1': 'L76gVFxtfi8' } },
  33900: { name: "Laid-Back Camp △", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'Z-K2mS2SG6M' } },
  45368: { name: "In/Spectre", from: "Crunchyroll", audio: "English dub", videos: { '1x1': '-fECLAmqZsk' } },
  13931: { name: "Kiznaiver", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'wVM2WzBipek' } },
  23554: { name: "Miss Kobayashi's Dragon Maid", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'o_kSDQGYPmM' } },
  47470: { name: "Rent-A-Girlfriend", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'jTogJxr9AkA' } },
  49732: { name: "Noblesse", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'eaavz51l87g' } },
  45746: { name: "Toilet-Bound Hanako-kun", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'wQeYbrY01ac' } },
  50863: { name: "To Your Eternity", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 't118vPoMrag' } },
  55870: { name: "Seirei Gensouki: Spirit Chronicles", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'Ca3qeW8_kHQ' } },
  78798: { name: "I'll Become a Villainess Who Goes Down in History", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'Xz1UWcebrEw' } },
  79375: { name: "I Left My A-Rank Party to Help My Former Students Reach the Dungeon Depths!", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'ORdzyxApS2Q' } },
  12309: { name: "Great Teacher Onizuka", from: "RetroCrush", audio: null, videos: { '1x1': 'NOqVMFFCERw', '1x2': 'P2lX18PkUq8', '1x3': 'BrPOepULaJk', '1x4': '3eZWq7IAMZI', '1x5': '1HOq_cDQETU', '1x6': '8rSf1kAEhW8', '1x7': 'a0-ADnMMX6U' } },
  10292: { name: "Hajime no Ippo", from: "RetroCrush", audio: null, videos: { '1x1': 'R2xiXwSwOTg', '1x2': 'R6JQKzJIgyI', '1x8': 'uZmfbATi_vs' } },
  76381: { name: "My Deer Friend Nokotan", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { 'full': 'vJMhT9bZlMU', '1x1': 'z-4pdSmVqls', '1x2': 'oBQKmGl9_7w' } },
  77259: { name: "Tougen Anki: Legend of the Cursed Blood", from: "It's Anime", audio: "Several languages, with subtitles", videos: { 'full': 'RRkAY_5PMvU', '1x1': 'i361g8Xaevs', '1x2': '6-CyGSelp_k', '1x3': 'D3rpbeNrPdw', '2x12': 'N8pIT31UTp0' } },
  81841: { name: "Tasokare Hotel", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { '1x1': 'RQKw8KfDpmk', '1x2': 'CL_1y_cYkY8', '1x3': '8oAc5kGLQ7c' } },
  90806: { name: "Kill Blue", from: "It's Anime", audio: "Several languages, with subtitles", videos: { 'full': 'mrxUeGMlwaA', '1x1': 'hU7rzDKlH2w' } },
  80957: { name: "There's No Freaking Way I'll Be Your Lover! Unless...", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { '1x1': 'wyyXL__Awlk', '1x3': 'DA2sRF4tBmw' } },
  85254: { name: "Hell Teacher: Jigoku Sensei Nube", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { '1x10': 'sPVtG89y6Bs', '1x12': '973gZwsfyIs' } },
  25616: { name: "Yakitate!! Japan", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { '1x19': 'XyGLfNLIlOo', '1x20': 'wqZM9e749Ek', '1x38': 'ozrlfAm5l5I' } },
  92850: { name: "My Stepmother and Stepsisters Aren't Wicked", from: "It's Anime", audio: "Japanese, subtitles in many languages", videos: { 'full': 's_2McgRRvvg' } },
  18739: { name: "Bananya", from: "TMS Anime", audio: "English dub", kids: 6, videos: { 'full': 'Nw539jNQEl8' } },
  75380: { name: "No Longer Allowed in Another World", from: "Crunchyroll", audio: "English dub", videos: { '1x1': 'dFd2Bf4svNo' } },
  44394: { name: "Shin Chuuka Ichiban!", from: "It's Anime", audio: "Japanese, English subtitles", videos: { '2x13': 'FiBXxujmrlE' } },
  7646: { name: "Sonic X", from: "TMS Anime", audio: "English dub", kids: 6, videos: { '1x1': '9CGih4gMRlk', '1x2': 'aBgPO32-ka0', '1x3': 'PzifMBqaEvU', '1x4': 'BNi7ZoeJOOE', '1x5': 'qBsRxGQhDKs', '1x6': 'ZDygQeO9jzo', '1x7': '7tB2LgOx8fA', '1x8': '9KYeihPwS7Q', '1x9': 'ZcYxdLTcGvA', '1x10': 'VwYQ0DnPjWI', '1x11': 'FTMUZlg7WEg', '1x12': 'EbmRA75fF6Y', '1x13': 'WurTQwB-j-U', '1x14': 'uNqSxwLTjG4', '1x15': 'w0uuhC6LlFM', '1x24': '039J77RlR5M', '2x6': 'OwYJkhG6xNc', '2x9': 'NEypfVRripI', '2x12': '5d0m3UcNnWs', '2x17': 'GxZnyfL9xFw', '3x21': 'CkI-2j6V7sQ' } },
  5611: { name: "Cybersix", from: "TMS Anime", audio: "English dub", videos: { '1x1': 'nHlhHImKxyE', '1x2': 'qPxN2Zw-5yQ', '1x3': 'TgWQ8hHReHg', '1x4': 'YtkXdSNHpbQ', '1x5': '-bOm04p_OxY', '1x6': 'GAOntNveMKI', '1x7': 'xSKz_EF3Cd8', '1x8': 'Pd4K0VZbOs8', '1x9': 'E5CGDpwijpM', '1x10': 'cPDqRQ-gg9E', '1x11': 'cTVypBnUvKA', '1x12': 'rYzwa_YKxEI', '1x13': 'UDf0ypp9BmY' } },
  11407: { name: "Lupin III", from: "TMS Anime", audio: "English dub", videos: { '4x1': 'K8LrLO_omys', '4x3': 'rEvMcDeepxQ', '4x4': 'y2ieKagfuyc', '4x5': 'udgyWxC-7zA', '4x14': 'koAYxuarg8k', '4x15': 'ow3tQ7NzGH4' } }
};

export async function importAnime() {
  let count = 0;
  for (const [japanese, english] of Object.entries(ENGLISH)) for (const t of all(`SELECT id FROM titles WHERE source='tvmaze' AND name=?`, japanese)) { run('UPDATE titles SET name=?, original_name=? WHERE id=?', english, japanese, t.id); index(t.id); }
  for (const [ext, show] of Object.entries(EPISODES)) {
    const t = get(`SELECT id,detail FROM titles WHERE source='tvmaze' AND ext_id=?`, ext); if (!t) continue;
    const names = new Map((JSON.parse(t.detail || '{}').episodes || []).map(e => [`${e.season}x${e.number}`, e.name]));
    for (const [code, video] of Object.entries(show.videos)) {
      if (get('SELECT 1 FROM sources WHERE title_id=? AND url=?', t.id, video) || !await embeddable(video).catch(() => false)) continue;
      const full = code === 'full', [season, episode] = full ? [0, 0] : code.split('x').map(Number);
      run(`INSERT INTO sources(title_id,season,episode,kind,url,label,content,audio,license,active,status,checked) VALUES(?,?,?,'youtube',?,?,?,?,?,1,'ok',?)`,
        t.id, season, episode, video, `YouTube · ${show.from}`, full ? 'season' : 'episode', show.audio, `Official YouTube embed · https://www.youtube.com/watch?v=${video}`, Date.now());
      if (!full) run('INSERT INTO episodes_fts(name,title_id,season,episode) VALUES(?,?,?,?)', names.get(code) || `Episode ${episode}`, t.id, season, episode);
      count++;
    }
    if (show.kids !== undefined) run('UPDATE titles SET kids=COALESCE(kids,?) WHERE id=?', show.kids, t.id);
  }
  log('info', 'anime', `${count} official anime episodes added`);
  return count;
}
