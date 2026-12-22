// Modern films and series that makers publish on their own YouTube channels, shown in YouTube's embedded player.
// New videos are read from YouTube's public feeds; nothing is copied or downloaded. Only channels known to belong to the maker are listed.
import { get, all, run, now, log } from './db.js';
import { upsertTitle } from './catalog.js';
import { transaction, sparql } from './open.js';
import { pool } from './free.js';
import { importAnime } from './anime.js';
import { importLibrary } from './library.js';
import { youtubeCheck, embeddable } from './external.js';

const FEEDS = () => process.env.YOUTUBE_BASE || 'https://www.youtube.com';
const SKIP = /road from erebus|^nano\b|\bslut|prostitut|brides for sale|gamma protocol|trailer|teaser|making.of|showreel|\bvfx\b|behind the scenes|highlights|\bOST\b|music video|livestream|live stream|#shorts|coming soon|[぀-ヿ一-鿿]|\bUK:/i;
const film = (id, channel, genres, more) => ({ id, channel, genres, kind: 'film', ...more });
const show = (id, channel, name, genres, about, more) => ({ id, channel, name, genres, about, kind: 'series', ...more });

export const CHANNELS = [
  film('DUST', 'UC7sDT8jZ76VLV1u__krUutA', ['Science Fiction']),
  film('ALTER', 'UCMOB6uDg7e-h8OuCw8dK2_Q', ['Horror']),
  film('Omeleto', 'UCTMt7iMWa7jy0fNXIktwyLA', ['Drama']),
  film('GOBELINS', 'UC-vrN89jIox3XqAKbEMeFgQ', ['Animation'], { only: /short film/i }),
  film('CGMeetup', 'UCrSvhrtUgpZT3EU0x1Zoy-w', ['Animation'], { only: /film|animated/i }),
  film('TheCGBros', 'UC-1rx8j9Ggp8mp4uD0ZdEIA', ['Animation'], { only: /short/i }),
  // Older films are left out: a year from 2000 on has to be in the title, or the film is listed here.
  film('DW Documentary', 'UCW39zufHfsuGgpLviKh297Q', ['Documentary']),
  film('Free Documentary', 'UCijcd0GR0fkxCAZwkiuWqtQ', ['Documentary'], { parts: true }),
  film('Free Documentary Nature', 'UCQtW2oz8ec8pHjjxawujNjg', ['Documentary', 'Nature'], { parts: true }),
  film('NOVA', 'UCjHz5SVHeMT0AViCYZvsGDA', ['Documentary'], { only: /full documentary/i }),

  show('pokemon-tv', 'UC8wrbl5viYtQmRUgdFdf4ew', 'Pokémon TV', ['Anime', 'Animation', 'Adventure', 'Family'], 'Full Pokémon episodes with Ash and Pikachu, from the official Pokémon TV channel.', { only: /full episode/i, anime: 1, kids: 6, audio: 'English dub', rank: 100, words: 'Ash Pikachu Charizard Satoshi' }),
  show('pokemon-first', 'UCFctpiB_Hnlk3ejWfHqSm6Q', 'Pokémon: First Episodes', ['Anime', 'Animation', 'Adventure', 'Family'], 'The first episode of the newer Pokémon series, from the official Pokémon channel.', { only: /full episode|generations episode/i, anime: 1, kids: 6, audio: 'English dub', rank: 92, words: 'Ash Pikachu Liko Roy Horizons Journeys',
    videos: { '8SJSS_CB6jE': 'Pokémon Journeys: Enter Pikachu!', AupFEoIkSAE: 'Black & White: In the Shadow of Zekrom!', SeJkcF6gYjA: 'XY: Kalos, Where Dreams and Adventures Begin!', oVm96zTiSl0: 'Sun & Moon: Alola to New Adventure!', '1Z7saW4wwSk': 'Horizons: The Pendant That Starts It All', 'iE-at9RW3VI': 'Horizons Season 3: Eyes to the Skies Once Again' } }),
  show('dragon-ball', null, 'Dragon Ball: Goku Trailers and Clips', ['Anime', 'Animation', 'Action'], 'Official trailers, openings and clips with Goku, by Toei Animation, Crunchyroll and Netflix Anime. Full episodes play at Crunchyroll.', { anime: 1, rank: 99, words: 'Goku Vegeta Gohan Beerus Daima Super Dragonball DBZ Son Goku',
    videos: { '9LX7Mk0iR68': 'An Ordinary Day for Goku', W9W5CLUGjbU: 'Dragon Ball Super: Beerus, Trailer', CFgEL7ei8VE: 'Dragon Ball Super: Beerus, Super Surge Trailer', 'p7j-iOhl8GI': 'Dragon Ball Super: Beerus, Opening', ohVyyYSd7IE: 'Dragon Ball Super: Beerus, Ending', '0wMBz2xdI_s': 'Dragon Ball DAIMA, Trailer',
      ezbYAglQoxI: 'Dragon Ball DAIMA, Main Trailer', U3oMwgVpXXU: 'Dragon Ball DAIMA, Climax Trailer', YUDbl9qBihk: 'Dragon Ball DAIMA, Opening', eSfW1c2mYkk: 'Drawing Ultra Instinct Goku' }, clips: 1 }),
  show('gundam-seed-destiny', 'UCejtUitnpnf8Be-v5NuDSLw', 'Mobile Suit Gundam SEED Destiny', ['Anime', 'Animation', 'Action', 'Science Fiction'], 'Episodes with English voices, from the official Gundam channel.', { only: /SEED DESTINY.*Episode/i, anime: 1, audio: 'English dub', rank: 90, words: 'Gundam' }),
  show('beyblade', 'UCktgoAFaL39_rYfiMZiD9jw', 'Beyblade', ['Anime', 'Animation', 'Action', 'Family'], 'Episodes of Beyblade Metal Fusion, Metal Masters, Burst and X, from the official channel.', { only: /episode ?\d|\bep\.? ?\d/i, not: /clip|switchstrike/i, anime: 1, kids: 6, audio: 'English dub', rank: 91,
    seasons: [[/METAL FUSION/i, 'Metal Fusion'], [/METAL MASTERS/i, 'Metal Masters'], [/BURST/i, 'Burst'], [/BEYBLADE X/i, 'Beyblade X']] }),
  show('mr-bean', 'UCkAGrHCLFmlK3H2kd6isipg', 'Mr Bean', ['Comedy', 'Family'], 'Mr Bean, live action and animated, from the official channel.', { kids: 6, rank: 96 }),
  show('oggy', 'UCNEKMkg_DG8eAyR1BNWsSvw', 'Oggy and the Cockroaches', ['Animation', 'Comedy', 'Family'], 'Full episodes and collections from the official Oggy channel.', { kids: 6, rank: 88 }),
  show('masha', 'UCu59yAFE8fM0sVNTipR4edw', 'Masha and the Bear', ['Animation', 'Comedy', 'Family'], 'Episodes and collections from the official channel.', { kids: 0, rank: 87 }),
  show('simons-cat', 'UCH6vXjt-BA7QHl0KnfL-7RQ', 'Simon\'s Cat', ['Animation', 'Comedy', 'Family'], 'Short films about a hungry cat and his human, from the official channel.', { kids: 0, rank: 80 }),
  show('peppa-pig', 'UCAOtE1V7Ots4DjM8JLlrYgg', 'Peppa Pig', ['Animation', 'Family'], 'Stories from the official Peppa Pig channel.', { kids: 0, rank: 78 }),
  show('thomas', 'UC0qrcKuayvbMtPj-WXNFylA', 'Thomas & Friends', ['Animation', 'Family'], 'Episodes and clips from the official channel.', { kids: 0, rank: 74 }),
  show('wild-kratts', 'UCxEmDFo1yUbbxjEb9RjitVA', 'Wild Kratts', ['Animation', 'Animals', 'Education', 'Family'], 'Animal adventures from the official channel.', { kids: 6, rank: 70 }),
  show('lego', 'UCP-Ng5SXUEt0VE-TXqRdL6g', 'LEGO Mini Movies', ['Animation', 'Family'], 'Short animated films by LEGO.', { only: /mini movie|cartoon|animation|episode/i, kids: 6, rank: 76 }),
  show('bakugan', 'UCZ8_wntNdHu_VVJUItyupqA', 'Bakugan', ['Anime', 'Animation', 'Action', 'Family'], 'Full episodes from the official Bakugan channel.', { only: /Bakugan Full Episodes/i, anime: 1, kids: 6, audio: 'English dub', rank: 88, words: 'Dan Drago Dragonoid Shun Brawlers' }),
  show('yu-gi-oh', 'UCZuVXrpKTUn_KEzRQgFgMWg', 'Yu-Gi-Oh! Duel Monsters', ['Anime', 'Animation', 'Action', 'Family'], 'Episodes of the original series, from the official Yu-Gi-Oh! channel.', { only: /Season \d+, Episode \d+/i, anime: 1, kids: 6, audio: 'English dub', rank: 89, words: 'Yugi Kaiba' }),
  show('vanguard', 'UCyaL8QllDEAYiqpFz0tBWog', 'Cardfight!! Vanguard', ['Anime', 'Animation', 'Action'], 'Episodes in Japanese with English subtitles, from the official channel.', { only: /^\[Sub(bed)?\]\s*\[Episode \d+\]/i, anime: 1, audio: 'Japanese, English subtitles', rank: 77 }),
  show('ultraman', 'UChqo-AhoiFreyqWG5zDvSaA', 'Ultraman', ['Action', 'Science Fiction'], 'Episodes with English voices, from the official English Ultraman channel.', { only: /episode \d+/i, not: /preview/i, audio: 'English dub', rank: 85,
    seasons: [[/ARC/, 'Ultraman Arc'], [/BLAZAR/, 'Ultraman Blazar'], [/OMEGA/, 'Ultraman Omega'], [/TEO/, 'Ultraman Teo']] }),
  show('shaun', 'UCS7H8U-n5mINVJjJsaRtGHg', 'Shaun the Sheep', ['Animation', 'Comedy', 'Family', 'Animals'], 'Full episodes from the official Shaun the Sheep channel.', { kids: 0, rank: 95 }),
  show('tom-jerry', 'UC9trsD1jCTXXtN3xIOIU8gg', 'WB Kids: Tom & Jerry and Friends', ['Animation', 'Comedy', 'Family'], 'Tom & Jerry, Looney Tunes and Scooby-Doo, from the official WB Kids channel.', { kids: 6, rank: 97, words: 'Tom Jerry Bugs Bunny Tweety Scooby-Doo Looney Tunes' }),
  show('cartoon-network', 'UCMsgXPD3wzzt8RxHJmXH7hQ', 'Cartoon Network', ['Animation', 'Comedy', 'Adventure', 'Family'], 'Teen Titans Go!, Gumball, Ben 10 and more, from the official channel.', { kids: 9, rank: 90, words: 'Teen Titans Go Gumball Ben 10 Adventure Time We Bare Bears' }),
  show('marvel-hq', 'UCxwitsUVNzwS5XBSC5UQV8Q', 'Marvel HQ', ['Animation', 'Action', 'Superhero', 'Family'], 'Spider-Man, Spidey and the Avengers in animated episodes, from the official Marvel HQ channel.', { only: /full episode|S\d+ ?E\d+|short/i, kids: 6, rank: 94, words: 'Spider-Man Spidey Hulk Avengers Iron Man' }),
  show('disney-jr', 'UCNcdbMyA59zE-Vk668bKWOg', 'Disney Jr.', ['Animation', 'Family'], 'Mickey Mouse, Winnie the Pooh and friends, from the official Disney Jr. channel.', { kids: 0, rank: 92, words: 'Mickey Mouse Minnie Donald Duck Goofy Winnie the Pooh' }),
  show('disney-kids', 'UC7Gf2tZ8coTX2ckTPgn62iQ', 'Disney Kids', ['Animation', 'Family'], 'Mickey Mouse cartoons, Tangled and more, from the official Disney Kids channel.', { not: /^AD\b/, kids: 6, rank: 89, words: 'Mickey Mouse Rapunzel Moana Frozen Elsa Anna' }),
  show('pbs-kids', 'UCrNnk0wFBnCS1awGjq_ijGQ', 'PBS KIDS', ['Animation', 'Education', 'Family'], 'Daniel Tiger, Wild Kratts, Super Why and more, from the official PBS KIDS channel.', { only: /full (episode|movie)/i, kids: 0, rank: 86, words: 'Daniel Tiger Super Why Wild Kratts Arthur' }),
  show('sesame-street', 'UCoookXUzPciGrEZEXmh4Jjg', 'Sesame Street', ['Education', 'Music', 'Family'], 'Songs and stories with Elmo and friends, from the official channel.', { kids: 0, rank: 83, words: 'Elmo Cookie Monster Big Bird' }),
  show('numberblocks', 'UCPlwvN0w4qFSP1FllALB92w', 'Numberblocks', ['Animation', 'Education', 'Family'], 'Learn to count with the Numberblocks, from the official channel.', { kids: 0, rank: 81 }),
  show('scishow-kids', 'UCRFIPG2u1DxKLNuE3y2SjHA', 'SciShow Kids', ['Education', 'Family'], 'Answers to curious questions about the world.', { kids: 0, rank: 72 }),
  show('natgeo-kids', 'UCXVCgDuD_QCkI7gTKU7-tpg', 'Nat Geo Kids', ['Education', 'Animals', 'Family'], 'Amazing animals and adventures, from the official channel.', { kids: 6, rank: 85 }),
  show('free-school', 'UCebMFnw6WxozGmqGekJHOJg', 'Free School', ['Education', 'Animals', 'Family'], 'Science, animals, art and history explained for children.', { kids: 6, rank: 63 }),
  show('art-hub', 'UC5XMF3Inoi8R9nSI8ChOsdQ', 'Art for Kids Hub', ['Education', 'Family'], 'Learn to draw, step by step.', { kids: 0, rank: 71 }),
  show('miraculous', 'UCWjVfZ3VnyUwBEOkuOlaU3g', 'Miraculous: Tales of Ladybug & Cat Noir', ['Animation', 'Superhero', 'Adventure', 'Family'], 'Episodes, collections and clips from the official Miraculous channel.', { kids: 6, rank: 88, words: 'Ladybug Marinette' }),
  show('my-little-pony', 'UC9qgVkKRZUXcgHdf35Z-8dw', 'My Little Pony', ['Animation', 'Adventure', 'Family'], 'Episodes and songs from the official channel.', { kids: 0, rank: 79, words: 'Twilight Sparkle Rainbow Dash' }),
  show('paw-patrol', 'UCUe6ZpY6TJ0no8jI4l2iLxw', 'Nick Jr.: PAW Patrol and Friends', ['Animation', 'Adventure', 'Family'], 'PAW Patrol, Blaze and more, from the official Nick Jr. channel.', { not: /¡|Parte|Pat' Pat/i, kids: 0, rank: 93, words: 'Paw Patrol Chase Marshall Skye Blaze' }),
  show('zig-sharko', 'UCcKJJuOe2tOqgrKw0Gks-sw', 'Zig & Sharko', ['Animation', 'Comedy', 'Family'], 'Full episodes and collections from the official channel.', { kids: 6, rank: 82 }),
  show('booba', 'UCKS1HX4moHCcDBZnM9k4giw', 'Booba', ['Animation', 'Comedy', 'Family'], 'A curious little creature discovers the world.', { kids: 0, rank: 76 }),
  show('om-nom', 'UCQm7lPfyFeVL8CBGDtT1ARQ', 'Om Nom Stories', ['Animation', 'Comedy', 'Family'], 'The green star of Cut the Rope in his own series.', { kids: 0, rank: 73 }),
  show('pingu', 'UCM88mtSE0zRTn5ae4EbYcuw', 'Pingu', ['Animation', 'Comedy', 'Family'], 'The little penguin, from the official channel.', { kids: 0, rank: 80 }),
  show('teletubbies', 'UCOk55dAgB8VnMlhaTEMeX5A', 'Teletubbies', ['Family'], 'From the official WildBrain channel.', { kids: 0, rank: 64 }),
  show('fireman-sam', 'UCAJetkuJ2zz92WOJCrQvfkw', 'Fireman Sam', ['Animation', 'Adventure', 'Family'], 'Rescue adventures from the official channel.', { kids: 0, rank: 77 }),
  show('super-simple', 'UCLsooMJoIpl_7ux2jvdPB-Q', 'Super Simple Songs', ['Music', 'Animation', 'Family'], 'Songs for young children.', { kids: 0, rank: 67 }),
  show('cocomelon', 'UCbCmjCuTUZos6Inko4u57UQ', 'CoComelon', ['Music', 'Animation', 'Family'], 'Nursery rhymes and songs from the official channel.', { kids: 0, rank: 78 }),
  show('blippi', 'UC5PYHgAzJ1wLEidB58SK6Xw', 'Blippi', ['Education', 'Family'], 'Learn with Blippi, from the official channel.', { kids: 0, rank: 70 }),
  show('mark-rober', 'UCY1kMZp36IQSyNx_9h4mpCg', 'Mark Rober', ['Technology', 'Education', 'Documentary'], 'Wild engineering experiments.', { rank: 81 }),
  show('mkbhd', 'UCBJycsmduvYEL83R_U4JriQ', 'Marques Brownlee', ['Technology'], 'Phones, cars and gadgets, tested.', { rank: 65 }),
  show('space-time', 'UC7_gcs09iThXybpVgjHZ_7g', 'PBS Space Time', ['Technology', 'Documentary'], 'Space, physics and the universe.', { rank: 62 }),
  show('tiny-desk', 'UC4eYXhJI4-7wSWc8UNRwD4A', 'NPR Tiny Desk Concerts', ['Music'], 'Famous artists play live behind a desk.', { only: /tiny desk/i, rank: 74 }),
  show('olympics', 'UCTl3QQTvqHFjurroKxexy2Q', 'Olympic Games', ['Sport'], 'Great moments and full finals from the official channel.', { rank: 61, all: 1 }),
  show('ign', 'UCKy1dAqELo0zrOtPkf0eTMw', 'IGN', ['Gaming'], 'News, reviews and features about games.', { rank: 58 }),
  show('natgeo', 'UCpVm7bg6pXKo1Pr6k5kxG9A', 'National Geographic', ['Documentary'], 'Documentaries and clips from the official channel.', { rank: 82 }),
  show('bbc-earth', 'UCwmZiChSryoWQCZMIQezgTg', 'BBC Earth', ['Documentary', 'Nature'], 'The natural world in close-up, from the official channel.', { rank: 84 }),
  show('kurzgesagt', 'UCsXVk37bltHxD1rDPwtNM8Q', 'Kurzgesagt – In a Nutshell', ['Documentary', 'Animation'], 'Big questions about science and life, explained in animation.', { rank: 86 }),
  show('ted-ed', 'UCsooa4yRKGN_zEE8iknghZA', 'TED-Ed', ['Documentary', 'Animation'], 'Short animated lessons on almost anything.', { rank: 68 }),
  show('veritasium', 'UCHnyfMqiRRG1u-2MsSQLbXA', 'Veritasium', ['Documentary'], 'Science, engineering and surprising experiments.', { rank: 72 }),
  show('crash-course', 'UCX6b17PVsYBQ0ip5gyeme-Q', 'Crash Course', ['Documentary'], 'Fast, clear courses in history, science and more.', { rank: 60 }),
  show('nasa', 'UCLA_DiR1FfKNvjuUpBHmylQ', 'NASA', ['Technology', 'Documentary'], 'Space missions and documentaries by NASA.', { rank: 66 }),
  show('red-bull', 'UCblfuW_4rakIf2h6aqANefA', 'Red Bull', ['Sport', 'Action'], 'Extreme sport and world records.', { rank: 73 })
];

const plain = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
async function feed(playlist) {
  for (let i = 0; ; i++) {
    const res = await fetch(`${FEEDS()}/feeds/videos.xml?playlist_id=${playlist}`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (res?.ok) return (await res.text()).split('<entry>').slice(1).map(e => { const part = re => plain(e.match(re)?.[1] || '');
      return { id: part(/<yt:videoId>([\w-]{11})</), title: part(/<media:title>([^<]*)</), about: part(/<media:description>([^<]*)</), date: part(/<published>(\d{4}-\d\d-\d\d)/), views: +part(/views="(\d+)"/) }; }).filter(v => v.id && v.title);
    await res?.body?.cancel();
    if (i === 2) { if (res?.status === 404) return []; throw new Error(`YouTube feed returned ${res?.status || 'no answer'}`); }
    await new Promise(r => setTimeout(r, process.env.YOUTUBE_BASE ? 0 : 1500));
  }
}

// "🏆CGI Short Film: "Runaway" - by X | TheCGBros" becomes "Runaway".
export function cleanTitle(title, channel) {
  const t = title.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200B-\u200D*]/gu, ' ').replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  const quoted = /film|short|animated/i.test(t) && t.match(/"\s*([^"]{2,80}?)\s*"/)?.[1];
  if (quoted) return capitals(quoted);
  const noise = new RegExp(`^(.*\\b(short film|full (movie|documentary|episodes?)|official|new episode|kids videos|best .*collection|starring|animals for kids|season \\d+)\\b.*|${channel.replace(/[^\w ]/g, '.')}.*)$`, 'i');
  const parts = t.split(/\s*(?:\||\/\/)\s*|\s+I\s+/).filter(Boolean);
  let name = parts.find(p => !noise.test(p)) || parts[0];
  name = name.replace(/\s*:?\s*(award winning )?(animated )?(animation |short )+film by .*$/i, '').replace(/\s*[-–]\s*(animation short film.*|gobelins|by .*|4k)$/i, '').replace(/\s*\((free )?full movie\)|\((19|20)\d\d\)|\s*\(full (episode|documentary)\)/gi, '').replace(/\s*full episode( in hd)?$/i, '').replace(new RegExp(`\\s*[-–]\\s*${channel.replace(/[^\w ]/g, '.')}$`, 'i'), '').trim();
  return capitals(name || t);
}
const capitals = s => s === s.toUpperCase() && /[A-Z]{3}/.test(s) ? s.toLowerCase().replace(/(^|[\s\-"(])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/^(Ftl|Scp|Ufo)\b/, w => w.toUpperCase()) : s;
// "Tom & Jerry | Snack Time! 🐭 | Classic Cartoon Compilation | WB Kids" becomes "Tom & Jerry: Snack Time!".
const SERIES = /^(mickey mouse clubhouse\+?|miraculous|miraculous chibi|tom (&|and) jerry|paw patrol|zig (&|and) sharko|pok[eé]mon|shaun the sheep season \d+|peppa pig|sesame street|national geographic kids)$/i;
const FILLER = /\s*(\((brand )?new[^)]*\)|\((s\d+ ?e\d+|season \d+|full episode|official[^)]*|original episode[^)]*|episode \d+[^)]*|part of [^)]*)\)|\[[^\]]*(full|sub|dub|episode)[^\]]*\]|best cartoon collection.*|(classic )?cartoon compilation|cartoons? for kids|(educational )?videos for (kids|toddlers)|-?\s*(pingu )?official channel|-official-|new episodes? in hd|new episode( \d{4})?|full episodes?$|brand new stories|for kids - freeschool| - freeschool)\s*/gi;
export function episodeName(title, show) {
  const own = show.replace(/ Duel Monsters$/, '').replace(/[^\w ]/g, '.');
  const parts = title.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200B-\u200D★☆]/gu, ' ').replace(/^\s*@\w+\s*-\s*/, '').split('|')
    .map(x => x.replace(FILLER, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–:,_]+|[\s\-–:,_]+$/g, '')).filter(x => x.length > 2);
  let name = parts[0] || title.trim();
  if (SERIES.test(name) && parts[1]) name = new RegExp(`^(${own})( |$)`, 'i').test(name) || /^miraculous/i.test(name) || /^national/i.test(name) ? parts[1] : `${name}: ${parts[1]}`;
  const short = name.replace(new RegExp(`^(the )?${own}(?: Duel Monsters)?\\s*(?:-|–|:)\\s*(Season \\d+, Episode \\d+\\s*-\\s*)?`, 'i'), '');
  return capitals(short.length > 3 ? short : name);
}
const large = id => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, small = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
async function sharp(id) { // is there a picture in high definition? Old, blurry videos have none.
  if (process.env.YOUTUBE_BASE) return true;
  const r = await fetch(large(id), { method: 'HEAD', signal: AbortSignal.timeout(10000) }).catch(() => null);
  return !!r?.ok;
}
// What a video really is, so a clip or trailer is never presented as a full film or episode.
export const contentOf = title => /trailer|teaser|\bPV\b/i.test(title) ? 'trailer' : /full (episode|movie)|(episode|\bep\.?) ?\d|S\d+ ?E\d+|all episodes|compilation|collection/i.test(title) ? 'episode' : /\bclips?\b|moments|highlights?|opening|ending|preview|top \d+|\bscene|music video/i.test(title) ? 'clip' : 'video';
const source = (titleId, id, label, content, audio = null, season = 0, episode = 0) => run(`INSERT INTO sources(title_id,season,episode,kind,url,label,content,audio,license,active,status,checked) VALUES(?,?,?,'youtube',?,?,?,?,?,1,'ok',?)`,
  titleId, season, episode, id, `YouTube · ${label}`, content, audio, `Official YouTube embed · https://www.youtube.com/watch?v=${id}`, now());

async function videosOf(c) {
  const found = new Map();
  // The most viewed and the newest long videos of the channel.
  if (c.channel) for (const list of ['UULP', 'UULF']) for (const v of await feed(list + c.channel.slice(2))) found.set(v.id, v);
  return [...found.values()].filter(v => !(c.all ? /trailer|podcast/i : SKIP).test(v.title) && (!c.only || c.only.test(v.title)) && !c.not?.test(v.title));
}

async function films(c) {
  let count = 0;
  for (const v of await videosOf(c)) {
    const year = +v.title.match(/\b(19|20)\d\d\b/)?.[0] || null;
    const made = c.videos?.[v.id] || (c.dated ? year : +v.date.slice(0, 4));
    if (!made || made < 2000 || get('SELECT 1 FROM sources WHERE url=?', v.id) || !await sharp(v.id) || !await embeddable(v.id)) continue;
    let name = cleanTitle(v.title, c.id);
    if (c.parts) { const [a, b] = v.title.split('|').map(x => x.trim()); if (b && !/free doc|best of/i.test(b)) name = `${a}: ${b}`; } // series name and subject
    if (get(`SELECT 1 FROM titles WHERE type='movie' AND source IN ('youtube','open') AND name=? COLLATE NOCASE`, name)) continue;
    const genres = c.dated ? ['Action', 'Thriller', 'Horror', 'Comedy', 'Drama', 'Fantasy', 'Mystery', 'Science Fiction', 'Crime', 'Romance'].filter(g => new RegExp(g === 'Science Fiction' ? 'sci.?fi' : g, 'i').test(v.title)) : c.genres;
    const id = upsertTitle({ source: 'youtube', ext_id: v.id, type: 'movie', name, overview: v.about.split('\n').find(l => l.trim().length > 40 && !/https?:|subscribe/i.test(l))?.trim().slice(0, 500) || `From the ${c.id} channel.`,
      poster: large(v.id), backdrop: large(v.id), year: made, release_date: c.dated ? `${made}-01-01` : v.date, popularity: (c.dated ? 60 : 20) + Math.log10(v.views + 1) * 4, language: 'en', genres: JSON.stringify(genres.length ? genres : c.genres),
      detail: JSON.stringify({ studios: [c.id], credit: { name: `${c.id} on YouTube`, url: `https://www.youtube.com/watch?v=${v.id}` } }) });
    source(id, v.id, c.id, c.dated ? 'feature' : 'film'); count++;
  }
  return count;
}

async function series(c) {
  const fixed = Object.entries(c.videos || {}).map(([id, name]) => ({ id, name, title: name, about: '', date: '' }));
  const row = get(`SELECT id,detail FROM titles WHERE source='youtube' AND type='tv' AND ext_id=?`, c.id), known = row ? JSON.parse(row.detail).episodes : [];
  const have = new Set(known.map(e => e.video)), found = [...fixed, ...(await videosOf(c)).filter(v => !c.videos?.[v.id])].filter(v => !have.has(v.id)), fresh = [];
  for (const v of found) if (!/^AD\b/.test(v.title) && await embeddable(v.id)) fresh.push(v); // no adverts
  if (!fresh.length) return 0;
  const names = new Map((row ? JSON.parse(row.detail).seasons : []).map(s => [s.number, s.name]));
  const taken = new Set(known.map(e => `${e.season}|${e.number}`)), added = [];
  // Episodes keep the number their maker gives them; the rest are counted on.
  for (const v of fresh.sort((a, b) => a.date < b.date ? -1 : 1)) {
    const code = v.title.match(/S0?(\d{1,2})E0?(\d{1,3})/i), named = c.seasons?.findIndex(([re]) => re.test(v.title));
    let season = code ? +code[1] : c.seasons ? named + 1 : c.channel && !v.name ? +v.title.match(/season ?(\d{1,2})/i)?.[1] || 0 : 1;
    let number = code ? +code[2] : !v.name ? +v.title.match(/ep(?:isode|\.)? ?(\d{1,3})/i)?.[1] || 0 : 0;
    if (!season && c.only && number) season = 1;
    if (!season || !number) { season = c.seasons || c.only ? season || 1 : 99; number = 1; while (taken.has(`${season}|${number}`)) number++; }
    if (taken.has(`${season}|${number}`)) continue;
    taken.add(`${season}|${number}`);
    names.set(season, c.seasons?.[season - 1]?.[1] || (season === 99 ? 'Videos' : `Season ${season}`));
    let name = v.name || episodeName(v.title, c.name);
    if (/^(beyblade|mobile suit|\W*$)/i.test(name) || /^【/.test(name)) name = v.title.split('|').pop().replace(/^\s*Ep\.? ?\d+\s*/i, '').match(/[A-Z].*/)?.[0].replace(/^.*Episode ?\d+:? ?/i, '').replace(/Videos For Kids/i, '').trim() || `Episode ${number}`;
    added.push({ video: v.id, content: c.clips ? (/clip|day|drawing|opening|ending/i.test(v.title) ? 'clip' : 'trailer') : contentOf(v.title), season, number, name, overview: '', still: small(v.id), air_date: v.date || null });
  }
  if (!added.length) return 0;
  const episodes = [...known, ...added].sort((a, b) => a.season - b.season || a.number - b.number);
  let cover = row ? null : episodes[0].video;
  if (cover) for (const e of [...episodes].slice(0, 8)) if (await sharp(e.video)) { cover = e.video; break; }
  transaction(() => {
    const id = upsertTitle({ source: 'youtube', ext_id: c.id, type: 'tv', name: c.name, overview: c.about, ...(cover ? { poster: large(cover), backdrop: large(cover) } : {}), year: null, popularity: c.rank, language: 'en', cast_names: c.words || '', anime: c.anime || 0, kids: c.kids ?? null,
      genres: JSON.stringify(c.genres), detail: JSON.stringify({ episodes, seasons: [...names].sort((a, b) => a[0] - b[0]).map(([number, name]) => ({ number, name })), credit: { name: `${c.name} on YouTube`, url: c.channel ? `https://www.youtube.com/channel/${c.channel}` : `https://www.youtube.com/watch?v=${episodes[0].video}` } }) });
    for (const e of added) { source(id, e.video, c.name, e.content, c.audio, e.season, e.number); run('INSERT INTO episodes_fts(name,title_id,season,episode) VALUES(?,?,?,?)', e.name, id, e.season, e.number); }
  });
  return added.length;
}

// The first video of a channel often has a poor picture. A number is the poster of the series at TVmaze, the rest is a chosen video.
const ART = {
  'bakugan': 26848, 'shaun': 704, 'beyblade': 4072, 'gundam-seed-destiny': 5361, 'yu-gi-oh': 4099, 'kurzgesagt': 21491, 'sesame-street': 6544, 'numberblocks': 25246, 'simons-cat': 6141, 'pingu': 6751, 'peppa-pig': 4972, 'vanguard': 5620,
  'fireman-sam': 8207, 'booba': 53612, 'thomas': 6458, 'om-nom': 19111, 'scishow-kids': 59555, 'veritasium': 74837, 'wild-kratts': 9188, 'blippi': 60848, 'teletubbies': 8401, 'space-time': 51169, 'crash-course': 33709,
  'pokemon-tv': 590, 'dragon-ball': 2368, 'mr-bean': 5251, 'tom-jerry': 4296, 'oggy': 2560, 'miraculous': 5557, 'zig-sharko': 45968, 'my-little-pony': 2818, 'paw-patrol': 894, 'natgeo': 'sPyAQQklc1s',
  'bbc-earth': 'iDaHPi8HOGA', 'nasa': 'wzi3DLxWALg', 'mark-rober': 'T9xsTO6ujqM', 'red-bull': 'Hz2F_S3Tl0Y', 'ted-ed': 'o5S5YWSfoK4', 'cocomelon': '020g-0hhCAU', 'lego': '0ojJMO0TkU0', 'art-hub': '_g4vy7H8bdo',
  'mkbhd': 'ESABTN4VtrA', 'free-school': '_kA-_aro3lI', 'ign': 'WfV-0Yv5vNY', 'disney-kids': 'lHhheCf0G1I', 'pbs-kids': 'PfgJJ2Sst6A', 'natgeo-kids': 'c013wYtubY4', 'super-simple': '-HOQGg7uuQQ',
  'olympics': 'VZvoufQy8qc', 'tiny-desk': 'XfzpYcwiUrA', 'marvel-hq': '1g_kpintScQ', 'cartoon-network': 'e-L0OhQ_ZS0', 'disney-jr': 'cGdcARGaYjE'
};
export function dress() {
  for (const [ext, art] of Object.entries(ART)) {
    const poster = typeof art === 'number' ? get(`SELECT poster p FROM titles WHERE source='tvmaze' AND ext_id=?`, String(art))?.p : large(art);
    if (poster) run(`UPDATE titles SET poster=? WHERE source='youtube' AND type='tv' AND ext_id=?`, poster, ext);
    if (typeof art === 'string') run(`UPDATE titles SET backdrop=? WHERE source='youtube' AND type='tv' AND ext_id=?`, poster, ext);
  }
}

export async function importChannels() {
  let count = 0;
  for (const c of CHANNELS) count += await (c.kind === 'film' ? films(c) : series(c)).catch(e => { log('warn', 'channels', `${c.id}: ${e.message}`); return 0; });
  count += await importAnime();
  count += importLibrary();
  dress();
  log('info', 'channels', `${count} new videos from official channels`);
  return count;
}

// Official trailers for well-known titles that do not play here, located through Wikidata and checked with YouTube.
export async function importTrailers(limit = 3000) {
  const wanted = new Map(all(`SELECT id,source,ext_id,type,detail FROM titles WHERE json_extract(detail,'$.trailer') IS NULL AND year>=1970 AND source IN ('tmdb','wikidata','tvmaze') AND id NOT IN (SELECT title_id FROM sources WHERE active=1) ORDER BY popularity DESC LIMIT 40000`).map(t => [`${t.source}|${t.type}|${t.ext_id}`, t.id]));
  const rows = [];
  for (const kinds of ['wd:Q11424', 'wd:Q29168811 wd:Q202866 wd:Q20650540 wd:Q5398426 wd:Q63952888 wd:Q581714 wd:Q1259759'])
    rows.push(...await sparql(`SELECT ?f ?v ?role ?m ?t ?z ?l WHERE { VALUES ?k {${kinds}} ?f wdt:P31 ?k; p:P1651 ?s; wikibase:sitelinks ?l. ?s ps:P1651 ?v. OPTIONAL{?s pq:P3831 ?role} OPTIONAL{?f wdt:P4947 ?m} OPTIONAL{?f wdt:P4983 ?t} OPTIONAL{?f wdt:P8600 ?z} }`));
  const val = (r, k) => r[k]?.value, marked = r => /Q(622550|66547489|110996780)$/.test(val(r, 'role') || ''), titles = new Map();
  for (const r of rows.filter(r => !val(r, 'role') || marked(r)).sort((a, b) => marked(b) - marked(a))) {
    const id = wanted.get(`tmdb|movie|${val(r, 'm')}`) || wanted.get(`tvmaze|tv|${val(r, 'z')}`) || wanted.get(`tmdb|tv|${val(r, 't')}`) || wanted.get(`wikidata|movie|${val(r, 'f').split('/').pop()}`) || wanted.get(`wikidata|tv|${val(r, 'f').split('/').pop()}`);
    if (!id) continue;
    const t = titles.get(id) || { id, links: +val(r, 'l') || 0, videos: [] };
    if (t.videos.length < 2 && !t.videos.includes(val(r, 'v'))) t.videos.push(val(r, 'v'));
    titles.set(id, t);
  }
  let count = 0;
  await pool([...titles.values()].sort((a, b) => b.links - a.links).slice(0, limit), 8, async t => {
    for (const v of t.videos) {
      const video = /^[\w-]{11}$/.test(v) && await embeddable(v).catch(() => false) && await youtubeCheck(v);
      if (!video || !/trailer|teaser|tráiler|bande.annonce|予告|예고|treiler|фрагман|трейлер/i.test(video.title)) continue;
      const picture = await sharp(v) ? large(v) : null;
      run(`UPDATE titles SET detail=json_set(COALESCE(detail,'{}'),'$.trailer',?), poster=COALESCE(poster,?), backdrop=COALESCE(backdrop,?) WHERE id=?`, v, picture, picture, t.id);
      count++; break;
    }
  });
  log('info', 'channels', `${count} trailers added`);
  return count;
}

/* ---------- trailers from the studios themselves ---------- */
const STUDIOS = { 'Sony Pictures': 'UCz97F7dMxBNOfGYu3rx8aCw', Universal: 'UCq0OueAsdxH6b8nyAspwViw', Paramount: 'UCF9imwPMSGz4Vq1NiTWCC7g', '20th Century': 'UC2-BeLxzUBSs0uSrmzWhJuQ', Lionsgate: 'UCJ6nMHaJPZvsJ-HmUmj1SeA', A24: 'UCuPivVjnfNo4mb3Oog_frZg',
  Disney: 'UC_976xMxPgzIa290Hqtk-9g', Illumination: 'UCq7OHvWO6Z3u-LztFdrcU-g', Netflix: 'UCWOA1ZGywLbqmigxE4Qlvuw', 'Prime Video': 'UCQJWtTnAHhEG5w4uN0udnUQ', 'Apple TV': 'UC1Myj674wRVXB9I4c6Hm5zA', 'HBO Max': 'UCx-KWLTKlB83hDI6UKECtJQ',
  Focus: 'UCU4SM3j_9TNWaSu8KdGV50g', Searchlight: 'UCor9rW6PgxSQ9vUPWQdnaYQ', 'Disney+': 'UCIrgJInjLS2BhlHOMDW7v0g', Marvel: 'UCvC4D8onUfXzvjTOM-dBfEA', 'Star Wars': 'UCZGYJFUizSax-yElQaFDp5Q', 'Warner Bros.': 'UCjmJDM5pRKbUlVIzDYYWb6g',
  Neon: 'UCpy5dRhZd-JbZP4NsrnLt1w', 'Aniplex USA': 'UCDb0peSmF5rLX7BvuTcJfCw', VIZ: 'UCV1da9peoqEwqr45bpTJsbQ', Crunchyroll: 'UC6pGDc4bFGD1_36IKv3FnYg', 'Netflix Anime': 'UCBSs9x2KzSLhyyA9IKyt4YA', HIDIVE: 'UCeFzTMpr7ik6oU5MT_YAYzg' };
// Anime trailers uploaded by the publishers, checked by hand.
const ANIME = { 'Naruto: Shippūden': '22R0j8UKRzY', 'One Piece': 'c9B1fwBaOdo', 'Solo Leveling': 'YvGSK8mIlt8', 'Attack on Titan': 'MUCN-JwUvbY', 'My Hero Academia': 'zz37nGym3OQ', 'Jujutsu Kaisen': 'pkKu9hLT-t8', 'Death Note': 'NlJZ-YgAt-c',
  'Bleach: Thousand-Year Blood War': '1sygUhb8Q2Y', 'Sword Art Online': 'C8Jl_-b7ju0', 'Sword Art Online The Movie: Ordinal Scale': '0d3i1DrhVaA', 'Spy × Family': '6sosTNRw_uQ', 'Spy x Family Code: White': '0brvdc_8gyo', 'Hunter x Hunter': 'Kv6GxnoUXCE',
  'Chainsaw Man': 'l96zmDlWCBk', 'Dragon Ball DAIMA': '0wMBz2xdI_s', 'Dragon Ball Super': 'W9W5CLUGjbU',
  'Naruto': 'yeUpnIKt6k4', 'Boruto: Naruto Next Generations': 'nQeIObeB--8', 'One Punch Man': 'YrS0M7zo_Gc', 'One-Punch Man': 'YrS0M7zo_Gc', "Frieren: Beyond Journey's End": 'Iwr1aLEDpe4', 'Sousou no Frieren': 'Iwr1aLEDpe4',
  'Cyberpunk: Edgerunners': 'ax5YUmkWf_Y', 'DAN DA DAN': 'usNUz9VEeVw', 'Tokyo Ghoul': 'vGuQeQsoRgU', 'Vinland Saga': 'f8JrZ7Q_p-8', 'The Apothecary Diaries': 'XYNGkSvFT8c', 'Neon Genesis Evangelion': '13nSISwxrY4',
  'Haikyuu!!': 'IZ8iIHpe4Lg', 'Haikyu!!': 'IZ8iIHpe4Lg', 'Blue Lock': 'IYeipQNZFxE', 'Kaiju No. 8': 'JwF7bhvnCxI', 'That Time I Got Reincarnated as a Slime': 'gqrkjNpoeQM', 'Bleach': '71vKYaA0hkA',
  'Tokyo Revengers': 'idlLFNNpZiI', 'Re:ZERO -Starting Life in Another World-': '7Do1apLKbko', 'Sakamoto Days': '9TbmxbckSjE', 'Dr. Stone': '7YZzYeBartM', 'Mob Psycho 100': '6UFhNlxsnPU', 'Ranma 1/2': 'V77a7NUof4I',
  'Ranma ½': 'V77a7NUof4I', 'Mushoku Tensei: Jobless Reincarnation': 'k5VxfJpzy1Q', 'Fairy Tail: 100 Years Quest': 'E1a5MRYIGUk', 'Fire Force': 'IAJLp_FE_9w', 'Black Butler': 'QEzaz6e0-ws', 'Blue Exorcist': '0HHNeeXrysA',
  'Cowboy Bebop': 'LSxTcaDBPbs', 'The Seven Deadly Sins: Four Knights of the Apocalypse': '9F2HFf-JJSg', 'Sailor Moon': 'OikHs-2zXO0', 'Pretty Guardian Sailor Moon Crystal': 'wh-F0vcasXc', 'Sailor Moon Crystal': 'wh-F0vcasXc',
  'InuYasha': 'UCFBsLagBPk', 'Yashahime: Princess Half-Demon': 'IZJIvdY_OVI', "JoJo's Bizarre Adventure": 'fvSKmPdD2a4', 'Delicious in Dungeon': 'n5JEoD7keVo', 'Gachiakuta': '3UkmWacjR7Q', "Hell's Paradise": '5vbDQ-IAPcs',
  "Hell's Paradise: Jigokuraku": '5vbDQ-IAPcs', 'Oshi no Ko': 'owauGV029V8', 'The Eminence in Shadow': 'L7LgAbGF-WY', 'Kaguya-sama: Love is War': 'S6p_PjK7naQ', 'Digimon Adventure:': 'wMzfEQz8tOg',
  Mashle: 'Gh8pzXi-2i0', 'Digimon Beatbreak': '7GPxtEpzRLA', 'Your Lie in April': 'aMJpI_fEsA4', 'Steins;Gate': 'qORM308v6bM', 'Dragon Ball Z Kai': 'kcmc5uvDgfA', 'Dragon Ball Kai': 'kcmc5uvDgfA', 'Kill la Kill': '85X_tmunBNY',
  'Puella Magi Madoka Magica': 'laTRlKXrCXk', 'Magia Record: Puella Magi Madoka Magica Side Story': 'ajL5szRPBGs', 'Assassination Classroom': 'kgNkGohA20k', 'Noragami': 'IQnnwUXd_0U', 'Soul Eater': 'pcAigv_MQAo',
  'WIND BREAKER': 'jp1bVUvYwYQ', 'Baki Hanma VS Kengan Ashura': 'jFtrgY3lmbQ', 'Zom 100: Bucket List of the Dead': 'ToTFR0NVmN0', 'My Deer Friend Nokotan': 'DiQuf1IpqhM', 'Mashle: Magic and Muscles': 'Gh8pzXi-2i0',
  'Code Geass: Rozé of the Recapture': 's8fhNAKbf_U' };
const key = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/×/g, 'x').replace(/&/g, 'and').replace(/^(the|marvel studios'?|marvel's|disney's|disney and pixar's) /, '').replace(/[^a-z0-9]/g, '');
// "SPIDER-MAN: NO WAY HOME - Official Trailer (HD)" becomes the film's name.
export function trailerName(title) {
  if (!/trailer/i.test(title) || /game|manga|blu.?ray|reaction|tomorrow|podcast|sign language|re-?release/i.test(title)) return null;
  const t = title.replace(/[“”"]/g, '').replace(/^official trailer( #?\d+)? *\| */i, '');
  const name = t.split(/\s*(?:\||–|—| - |\(|\[|\b(?:new |final |main |international |red band )?(?:official|teaser|trailer)\b|\bseason \d|\b2nd cour)/i).map(x => x.trim()).filter(Boolean)[0];
  return name?.length > 1 ? { name, year: +title.match(/\b(19|20)\d\d\b/)?.[0] || null } : null;
}
export async function importStudioTrailers() {
  const byName = new Map();
  for (const t of all(`SELECT id,name,original_name,type,year,anime,popularity FROM titles WHERE source IN ('tmdb','wikidata','tvmaze') AND (year>=1990 OR year IS NULL) ORDER BY popularity DESC`))
    for (const k of new Set([key(t.name), key(t.original_name || t.name)])) if (k) byName.set(k, [...(byName.get(k) || []), t]);
  const has = id => get(`SELECT 1 FROM titles WHERE id=? AND json_extract(detail,'$.trailer') IS NOT NULL`, id);
  const set = async (id, v) => { const picture = await sharp(v) ? large(v) : null; run(`UPDATE titles SET detail=json_set(COALESCE(detail,'{}'),'$.trailer',?), poster=COALESCE(poster,?), backdrop=COALESCE(backdrop,?) WHERE id=?`, v, picture, picture, id); };
  let count = 0;
  for (const [name, v] of Object.entries(ANIME)) {
    const t = v && (byName.get(key(name)) || []).find(x => x.anime);
    if (t && !has(t.id) && await embeddable(v) && await youtubeCheck(v)) { await set(t.id, v); count++; }
  }
  for (const [studio, channel] of Object.entries(STUDIOS)) {
    const animeOnly = /Aniplex|VIZ|Crunchy|Anime|HIDIVE/.test(studio), television = /Netflix|Prime|Apple|HBO|Disney\+/.test(studio);
    for (const list of ['UULP', 'UULF']) for (const v of await feed(list + channel.slice(2)).catch(e => { log('warn', 'channels', `${studio}: ${e.message}`); return []; })) {
      const film = trailerName(v.title); if (!film) continue;
      const uploaded = +v.date.slice(0, 4), year = film.year || uploaded;
      // The same name is not enough: the release has to fit the year of the trailer too.
      const t = (byName.get(key(film.name)) || []).filter(x => !animeOnly || x.anime).filter(x => x.type === 'tv' ? (animeOnly || television) && x.year && x.year <= uploaded + 1 && x.year >= uploaded - 10 : x.year ? Math.abs(x.year - year) <= 1 : false)
        .sort((a, b) => (television ? (b.type === 'tv') - (a.type === 'tv') : (b.type === 'movie') - (a.type === 'movie')) || Math.abs((a.year || 0) - year) - Math.abs((b.year || 0) - year))[0];
      if (!t || has(t.id) || !await embeddable(v.id).catch(() => false)) continue;
      await set(t.id, v.id); count++;
    }
  }
  log('info', 'channels', `${count} studio trailers added`);
  return count;
}
