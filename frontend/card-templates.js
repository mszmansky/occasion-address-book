// Photo card templates: printed cards (Christmas, holiday, religious, thank-you and New Year cards)
// with spots for your photos, a greeting and your names. Each is an invitation-style free layout,
// with a front, a back (more photos and a few words) and an inside for folded cards. Every template
// is laid out for both portrait and landscape cards, so turning the card in the Designer re-lays it
// and keeps your photos and words. Pure functions (unit tested in Node).

import { ART } from './label-styles.js';
import { artSvg as inviteArtSvg, artSize as inviteArtSize } from './invite-templates.js';
import { fontByKey } from './design-core.js';
import { freeHtml, photoHtml, ptToCqw, cardShape } from './layout-core.js';

export const CARD_THEMES = ['Christmas', 'Holidays', 'Religious', 'Thank You', 'New Year'];

// What printed cards print on (inches). Folded: a Letter sheet folded in half, each half a 5½ × 8½ card.
export const CARD_MEDIA = {
  card5x7: { name: '5 × 7 in cards', sheet: [5, 7], card: [5, 7], cols: 1, rows: 1, pad: 0.4 },
  postcard4x6: { name: '4 × 6 in postcards', sheet: [4, 6], card: [4, 6], cols: 1, rows: 1, pad: 0.3, postcard: true },
  avery8387: { name: 'Avery 8387 postcards (4¼ × 5½ in, 4 per sheet)', sheet: [8.5, 11], card: [4.25, 5.5], cols: 2, rows: 2, pad: 0.35, postcard: true },
  folded: { name: 'Folded card (5½ × 8½ in, Letter folded in half)', sheet: [8.5, 11], card: [5.5, 8.5], cols: 1, rows: 1, pad: 0.45, folded: true },
};

// ---------- artwork (drawn, transparent; used as small decorations) ----------
const GOLD = '#d4a017';
const bethlehem = () => `<g fill="${GOLD}"><circle cx="50" cy="44" r="13" opacity=".18"/>
  <path d="M50 2L54.2 40L80 44L54.2 48L50 98L45.8 48L20 44L45.8 40Z"/>
  <path d="M50 44L63 31L52.5 43L63 57L50 46.5L37 57L47.5 45L37 31Z" opacity=".7"/></g>`;
const cross = () => `<g stroke="${GOLD}" stroke-width="1.6" stroke-linecap="round" opacity=".55">${Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  return `<path d="M${(50 + Math.cos(a) * 20).toFixed(1)} ${(36 + Math.sin(a) * 20).toFixed(1)}L${(50 + Math.cos(a) * 32).toFixed(1)} ${(36 + Math.sin(a) * 32).toFixed(1)}"/>`;
}).join('')}</g><path d="M45 8h10v20h18v10H55v54H45V38H27V28h18z" fill="#8b6b3d"/>`;
const leaf = (x, y, rot, c) => `<ellipse cx="0" cy="-7" rx="3.6" ry="8" fill="${c}" transform="translate(${x} ${y}) rotate(${rot})"/>`;
const olive = () => `<path d="M10 82Q50 70 90 20" fill="none" stroke="#6b7f3a" stroke-width="2.4" stroke-linecap="round"/>
  ${[[22, 78, -40], [26, 76, 60], [36, 73, -30], [40, 70, 70], [50, 65, -20], [54, 61, 80], [63, 54, -10], [67, 49, 90], [75, 42, 0], [79, 36, 100], [86, 27, 20]].map(([x, y, r], i) => leaf(x, y, r, i % 2 ? '#7c8f4a' : '#5f7232')).join('')}
  <circle cx="45" cy="77" r="3.6" fill="#3f3d56"/><circle cx="70" cy="58" r="3.2" fill="#3f3d56"/>`;
const holly = () => `${['-28', '18', '-80'].map((r) => `<path d="M0 0C6-8 4-14 10-20C12-14 18-14 20-10C16-6 18 0 24-2C20 4 14 6 10 10C8 4 2 6 0 0Z" fill="#166534" transform="translate(50 52) rotate(${r}) scale(1.6)"/>`).join('')}
  <circle cx="46" cy="50" r="6" fill="#b91c1c"/><circle cx="56" cy="52" r="6" fill="#dc2626"/><circle cx="50" cy="60" r="6" fill="#991b1b"/>`;
const flake = (color) => () => `<g transform="translate(50 50) scale(.95)" fill="none" stroke="${color}">${ART.snowflake().replace(/stroke="[^"]*"/g, '').replace(/fill="[^"]*"/g, '')}</g>`;
const heart = (x, y, s, c) => `<path d="M${x} ${y + 9 * s}C${x - 14 * s} ${y}${' '}${x - 12 * s} ${y - 10 * s} ${x} ${y - 4 * s}C${x + 12 * s} ${y - 10 * s} ${x + 14 * s} ${y} ${x} ${y + 9 * s}Z" fill="${c}"/>`;
const heartTrio = () => `${heart(50, 42, 2.6, '#e11d48')}${heart(24, 66, 1.2, '#fb7185')}${heart(78, 70, 1.4, '#f43f5e')}`;

const CARD_ART = {
  bethlehem: { draw: bethlehem },
  cross: { draw: cross },
  olive: { draw: olive },
  holly: { draw: holly },
  flakeBlue: { draw: flake('#93c5fd') },
  flakeWhite: { draw: flake('#ffffff') },
  hearts: { draw: heartTrio },
};
const INVITE_ART = ['wreath', 'tree', 'ornaments', 'menorah', 'stars', 'fireworks', 'sparkler', 'blossoms'];

/** The template's decoration as a standalone SVG document ('' when it has none). */
export function cardArtSvg(t, scale = 1) {
  if (!t?.art) return '';
  if (INVITE_ART.includes(t.art)) return inviteArtSvg({ art: t.art }, scale);
  const a = CARD_ART[t.art];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${100 * scale}" height="${100 * scale}">${a.draw()}</svg>`;
}
export const cardArtSize = (t) => (INVITE_ART.includes(t?.art) ? inviteArtSize({ art: t.art }) : [100, 100]);

// ---------- layouts ----------
// Where things go, as percentages of the card, for portrait (5 × 7) and landscape (7 × 5). photos:
// the spots; words: the greeting and names (y: its top). The back has two photos and a few words;
// the inside (folded cards) just words.
const LAYOUTS = {
  hero3: {
    portrait: { photos: [[5, 4, 90, 50], [5, 56, 28.67, 17], [35.67, 56, 28.67, 17], [66.33, 56, 28.67, 17]], words: [5, 75, 90] },
    landscape: { photos: [[4, 6, 54, 88], [61, 6, 16.5, 27], [79.5, 6, 16.5, 27], [61, 36, 35, 24]], words: [59, 63, 39], small: true },
  },
  grid4: {
    portrait: { photos: [[5, 4, 44, 33], [51, 4, 44, 33], [5, 39, 44, 33], [51, 39, 44, 33]], words: [5, 76, 90] },
    landscape: { photos: [[4, 6, 29, 43], [35, 6, 29, 43], [4, 51, 29, 43], [35, 51, 29, 43]], words: [66, 34, 31], small: true },
  },
  overlay: {
    portrait: { photos: [[0, 0, 100, 100]], words: [10, 70, 80], box: true },
    landscape: { photos: [[0, 0, 100, 100]], words: [56, 56, 38], box: true, small: true },
  },
  five: {
    portrait: { photos: [[5, 4, 90, 38], [5, 44, 44, 19], [51, 44, 44, 19], [5, 65, 44, 19], [51, 65, 44, 19]], words: [5, 86, 90], tight: true },
    landscape: { photos: [[3, 6, 46, 62], [51, 6, 22, 30], [75, 6, 22, 30], [51, 38, 22, 30], [75, 38, 22, 30]], words: [5, 72, 90], tight: true },
  },
  strip: {
    portrait: { photos: [[5, 4, 58, 68], [66, 4, 29, 21.33], [66, 27.33, 29, 21.33], [66, 50.67, 29, 21.33]], words: [5, 75, 90] },
    landscape: { photos: [[4, 6, 29.33, 58], [35.33, 6, 29.33, 58], [66.67, 6, 29.33, 58]], words: [5, 68, 90] },
  },
  duo: {
    portrait: { photos: [[7, 4, 86, 33.5], [7, 39.5, 86, 33.5]], words: [5, 76, 90] },
    landscape: { photos: [[4, 6, 45, 57], [51, 6, 45, 57]], words: [5, 66, 90] },
  },
  banner: {
    portrait: { photos: [[5, 23, 90, 46], [5, 71, 44, 25], [51, 71, 44, 25]], words: [5, 3, 90] },
    landscape: { photos: [[4, 25, 46, 69], [52, 25, 44, 33.5], [52, 60.5, 44, 33.5]], words: [5, 3, 90], small: true },
  },
  trio: {
    portrait: { photos: [[8, 4, 84, 23.5], [8, 29.5, 84, 23.5], [8, 55, 84, 23.5]], words: [5, 81, 90], tight: true },
    landscape: { photos: [[4, 25, 29.33, 69], [35.33, 25, 29.33, 69], [66.67, 25, 29.33, 69]], words: [5, 3, 90], small: true },
  },
};
const BACK = {
  portrait: { art: [41, 5, 18], words: [10, 20, 80], photos: [[8, 36, 41, 34], [51, 36, 41, 34]], names: [10, 75, 80] },
  landscape: { art: [45, 4, 10], words: [12, 19, 76], photos: [[5, 35, 43, 44], [52, 35, 43, 44]], names: [10, 83, 80] },
};
const INSIDE = { portrait: [10, 28, 80], landscape: [12, 22, 76] };

const fam = (key) => fontByKey(key).stack.replace(/"/g, "'");
const WIDTH_IN = { portrait: 5, landscape: 7 };
const cq = (pt, orient) => Math.round(ptToCqw(pt, WIDTH_IN[orient]) * 1000) / 1000;
/** Centered lines of text: [text, pt, { font, color, gap (em above), spacing (em), weight, italic, upper }]. */
const lines = (orient, list) => list.map(([s, pt, o = {}]) => `<p style="text-align:center;margin:0${o.gap ? `;margin-top:${o.gap}em` : ''}"><span style="${o.font ? `font-family:${fam(o.font)};` : ''}font-size:${cq(pt, orient)}cqw${o.color ? `;color:${o.color}` : ''}${o.spacing ? `;letter-spacing:${o.spacing}em` : ''}${o.weight ? `;font-weight:${o.weight}` : ''}${o.italic ? ';font-style:italic' : ''}${o.upper ? ';text-transform:uppercase' : ''}">${s}</span></p>`).join('');

/** The year a card is for: next year for New Year cards sent late in the year. */
export function cardYear(t, now = new Date()) {
  const y = now.getFullYear();
  return t.theme === 'New Year' && now.getMonth() >= 9 ? y + 1 : y;
}

// ---------- the templates ----------
// title: the big words (| for a line break); titleFont, titlePt (on a portrait 5 × 7 card), accent: its
// color; frame: the photo spots' border and corners; message: the words on the back and inside.
const T = (id, name, theme, layout, orient, design, rest) => ({ id: `pc-${id}`, name, theme, layout, orient, design, ...rest });
const MSG = {
  Christmas: 'Wishing you a season filled with love, laughter and joy, and a very Merry Christmas.',
  Holidays: 'Wishing you peace, love and happiness this holiday season and all through the new year.',
  Religious: 'May the peace and blessings of this holy season fill your heart and home.',
  'Thank You': 'Thank you so much for your kindness. It meant the world to us.',
  'New Year': 'Here’s to a happy, healthy new year full of new memories. Thank you for being part of ours.',
};
// Each template's own words for the back and inside (Happy Hanukkah and He Is Risen have theirs above).
const MESSAGES = {
  'xmas-classic': 'Wishing you a season filled with love, laughter and joy, and a very Merry Christmas.',
  'xmas-bright': 'May your days be merry and bright, and your home full of love this Christmas.',
  'xmas-joy': 'Sending you all the joy of the season, today and all through the coming year.',
  'xmas-five': 'From our home to yours, wishing you a wonderful Christmas surrounded by the ones you love.',
  'xmas-jolly': 'Have a holly jolly Christmas, full of good cheer, cookies and plenty of fun!',
  'xmas-ours': 'Our family wishes your family a Christmas full of warmth, love and treasured moments together.',
  'xmas-tidings': 'Glad tidings and warm wishes to you and yours this Christmas and in the year ahead.',
  'xmas-trio': 'Thinking of you this Christmas and wishing you peace, happiness and a wonderful new year.',
  'hol-happy': 'Wishing you peace, love and happiness this holiday season and all through the new year.',
  'hol-greetings': 'Warmest greetings of the season and best wishes for a happy, healthy new year.',
  'hol-peace': 'May peace fill your heart, love fill your home and joy fill your holidays.',
  'hol-warm': 'Sending warm wishes for a cozy holiday season and a bright new year ahead.',
  'hol-snow': 'Wishing you snowy days, cozy nights and a holiday season filled with good cheer.',
  'hol-cheer': 'Here\u2019s to good friends, good food and lots of holiday cheer. Happy holidays!',
  'hol-winter': 'May your winter be filled with warmth, wonder and time with the ones you love.',
  'rel-adore': 'May the wonder of the Christ child fill your heart with joy this Christmas and always.',
  'rel-joy': 'May the joy of our Savior\u2019s birth be with you this Christmas and throughout the new year.',
  'rel-peace': 'Wishing you the peace and hope of Christmas, and God\u2019s blessings in the year to come.',
  'rel-blessed': 'May the peace and blessings of this holy season fill your heart and home.',
  'rel-rejoice': 'Rejoice! A Savior is born. Wishing you a joyful and blessed Christmas.',
  'rel-silent': 'May the quiet peace of that holy night be with you and your family this Christmas.',
  'rel-glory': 'Celebrating the gift of Christ\u2019s birth and wishing you a Christmas full of His love.',
  'ty-thanks': 'Thank you so much for your kindness. It meant the world to us.',
  'ty-gratitude': 'We are so grateful for your thoughtfulness and generosity. Thank you from the bottom of our hearts.',
  'ty-bunch': 'Thanks a bunch for thinking of us! You truly made our day.',
  'ty-much': 'Words can\u2019t say how much we appreciate you. Thank you so very much.',
  'ty-grateful': 'We\u2019re lucky to have you in our lives. Thank you for everything you do.',
  'ty-many': 'Many thanks for your kind gift and warm wishes. We appreciate you more than you know.',
  'ty-hearts': 'Your kindness touched our hearts. Thank you for being so wonderful!',
  'ty-everything': 'For your help, your support and your friendship, thank you for everything.',
  'ny-happy': 'Here\u2019s to a happy, healthy new year full of new memories. Thank you for being part of ours.',
  'ny-cheers': 'Cheers to new adventures, good health and much happiness in the year ahead!',
  'ny-hello': 'Out with the old, in with the new! Wishing you a fresh start and a wonderful year.',
  'ny-memories': 'Thank you for the memories of this past year. We can\u2019t wait to make more with you.',
  'ny-best': 'Best wishes for a new year filled with health, happiness and many blessings.',
  'ny-toast': 'Raising a glass to you and yours. May the new year bring you joy and prosperity.',
  'ny-sparkle': 'May your new year sparkle with love, laughter and wonderful surprises.',
  'ny-ring': 'Ring in the new year with hope and happiness! Wishing you all the best.',
};
const WHITE = { border: '5px solid #ffffff' };
const ROUND = { radius: '10px' };

export const CARD_TEMPLATES = [
  // Christmas
  T('xmas-classic', 'Merry Christmas', 'Christmas', 'hero3', 'portrait', { font: 'georgia', background: '#ffffff', color: '#1f2937', border: 'none', borderColor: '#b91c1c' },
    { title: 'Merry Christmas', titleFont: 'great-vibes', titlePt: 40, accent: '#b91c1c', art: 'holly' }),
  T('xmas-bright', 'Merry & Bright', 'Christmas', 'grid4', 'portrait', { font: 'georgia', background: '#7f1d1d', color: '#fef3c7', border: 'none', borderColor: '#d4a017' },
    { title: 'Merry & Bright', titleFont: 'playfair', titlePt: 34, accent: '#fcd34d', frame: WHITE, art: 'stars' }),
  T('xmas-joy', 'Joy', 'Christmas', 'overlay', 'portrait', { font: 'georgia', background: '#ffffff', color: '#14532d', border: 'none', borderColor: '#14532d' },
    { title: 'Joy', titleFont: 'great-vibes', titlePt: 54, accent: '#b91c1c', boxFill: '#ffffffe6', art: 'holly' }),
  T('xmas-five', 'Our Christmas', 'Christmas', 'five', 'portrait', { font: 'georgia', background: '#14532d', color: '#f0fdf4', border: 'none', borderColor: '#d4a017' },
    { title: 'Merry Christmas', titleFont: 'great-vibes', titlePt: 30, accent: '#fde68a', frame: WHITE, art: 'tree' }),
  T('xmas-jolly', 'Holly Jolly', 'Christmas', 'strip', 'landscape', { font: 'trebuchet', background: '#fef2f2', color: '#7f1d1d', border: 'double', borderColor: '#b91c1c' },
    { title: 'Have a Holly Jolly Christmas', titleFont: 'christmas', titlePt: 26, accent: '#b91c1c', frame: ROUND, art: 'ornaments' }),
  T('xmas-ours', 'From Our Family', 'Christmas', 'duo', 'landscape', { font: 'playfair', background: '#f8f5ef', color: '#1f2937', border: 'thin', borderColor: '#166534' },
    { title: 'Merry Christmas from Our Family to Yours', titleFont: 'playfair', titlePt: 22, accent: '#166534', upper: true, art: 'wreath' }),
  T('xmas-tidings', 'Tidings of Joy', 'Christmas', 'banner', 'portrait', { font: 'georgia', background: '#fdf6e3', color: '#3f2d1d', border: 'none', borderColor: '#9f1239' },
    { title: 'Tidings of Joy', titleFont: 'great-vibes', titlePt: 38, accent: '#9f1239', frame: ROUND, art: 'holly' }),
  T('xmas-trio', 'Christmas Trio', 'Christmas', 'trio', 'landscape', { font: 'cinzel', background: '#14532d', color: '#f0fdf4', border: 'none', borderColor: '#d4a017' },
    { title: 'Merry Christmas', titleFont: 'cinzel', titlePt: 28, accent: '#fde68a', spacing: 0.1, frame: WHITE, art: 'tree' }),
  // Holidays
  T('hol-happy', 'Happy Holidays', 'Holidays', 'hero3', 'portrait', { font: 'georgia', background: '#0f2744', color: '#e0f2fe', border: 'none', borderColor: '#93c5fd' },
    { title: 'Happy Holidays', titleFont: 'dancing', titlePt: 38, accent: '#ffffff', frame: WHITE, art: 'flakeWhite' }),
  T('hol-greetings', 'Season’s Greetings', 'Holidays', 'grid4', 'landscape', { font: 'cinzel', background: '#ffffff', color: '#1e3a8a', border: 'thin', borderColor: '#1e3a8a' },
    { title: 'Season’s Greetings', titleFont: 'cinzel', titlePt: 26, accent: '#1e3a8a', art: 'flakeBlue' }),
  T('hol-peace', 'Peace, Love & Joy', 'Holidays', 'five', 'landscape', { font: 'georgia', background: '#f5f0e6', color: '#3f2d1d', border: 'none', borderColor: '#b8860b' },
    { title: 'Peace · Love · Joy', titleFont: 'playfair', titlePt: 30, accent: '#9a3412', frame: ROUND, art: 'stars' }),
  T('hol-warm', 'Warmest Wishes', 'Holidays', 'overlay', 'landscape', { font: 'georgia', background: '#ffffff', color: '#1f2937', border: 'none', borderColor: '#1f2937' },
    { title: 'Warmest Wishes', titleFont: 'great-vibes', titlePt: 40, accent: '#9f1239', boxFill: '#ffffffe6', art: 'flakeBlue' }),
  T('hol-hanukkah', 'Happy Hanukkah', 'Holidays', 'hero3', 'landscape', { font: 'georgia', background: '#eff6ff', color: '#1e3a8a', border: 'thick', borderColor: '#1d4ed8' },
    { title: 'Happy Hanukkah', titleFont: 'playfair', titlePt: 32, accent: '#1d4ed8', frame: WHITE, art: 'menorah', message: 'Wishing you eight nights of light, love and joy. Happy Hanukkah!' }),
  T('hol-snow', 'Let It Snow', 'Holidays', 'duo', 'portrait', { font: 'trebuchet', background: '#e0f2fe', color: '#0c4a6e', border: 'none', borderColor: '#0c4a6e' },
    { title: 'Let It Snow', titleFont: 'pacifico', titlePt: 34, accent: '#0369a1', frame: WHITE, art: 'flakeBlue' }),
  T('hol-cheer', 'Holiday Cheer', 'Holidays', 'trio', 'portrait', { font: 'trebuchet', background: '#fff1f2', color: '#881337', border: 'thin', borderColor: '#be123c' },
    { title: 'Holiday Cheer', titleFont: 'lobster', titlePt: 32, accent: '#be123c', frame: ROUND, art: 'ornaments' }),
  T('hol-winter', 'Winter Wishes', 'Holidays', 'banner', 'landscape', { font: 'georgia', background: '#f8fafc', color: '#1e3a8a', border: 'none', borderColor: '#1e3a8a' },
    { title: 'Winter Wishes', titleFont: 'great-vibes', titlePt: 40, accent: '#1d4ed8', frame: ROUND, art: 'flakeBlue' }),
  // Religious
  T('rel-adore', 'O Come Let Us Adore Him', 'Religious', 'hero3', 'portrait', { font: 'georgia', background: '#1e1b4b', color: '#fef3c7', border: 'none', borderColor: '#d4a017' },
    { title: 'O Come Let Us|Adore Him', titleFont: 'cinzel', titlePt: 24, accent: '#fcd34d', frame: { border: '3px solid #d4a017' }, art: 'bethlehem' }),
  T('rel-joy', 'Joy to the World', 'Religious', 'grid4', 'portrait', { font: 'georgia', background: '#fffbeb', color: '#78350f', border: 'double', borderColor: '#b8860b' },
    { title: 'Joy to the World', titleFont: 'great-vibes', titlePt: 38, accent: '#9a3412', frame: ROUND, art: 'bethlehem', verse: '“For unto us a child is born.” Isaiah 9:6' }),
  T('rel-peace', 'Peace on Earth', 'Religious', 'overlay', 'portrait', { font: 'georgia', background: '#ffffff', color: '#1f2937', border: 'none', borderColor: '#1f2937' },
    { title: 'Peace on Earth', titleFont: 'cinzel', titlePt: 26, accent: '#1e3a8a', boxFill: '#ffffffe6', art: 'olive', verse: 'Luke 2:14' }),
  T('rel-blessed', 'Blessed Christmas', 'Religious', 'strip', 'portrait', { font: 'playfair', background: '#f8f5ef', color: '#14532d', border: 'thin', borderColor: '#b8860b' },
    { title: 'A Blessed Christmas', titleFont: 'great-vibes', titlePt: 34, accent: '#14532d', art: 'bethlehem' }),
  T('rel-rejoice', 'Rejoice', 'Religious', 'five', 'landscape', { font: 'georgia', background: '#ffffff', color: '#7f1d1d', border: 'none', borderColor: '#b91c1c' },
    { title: 'Rejoice', titleFont: 'cinzel', titlePt: 32, accent: '#b8860b', spacing: 0.2, frame: ROUND, art: 'bethlehem', verse: 'Philippians 4:4' }),
  T('rel-risen', 'He Is Risen', 'Religious', 'duo', 'landscape', { font: 'georgia', background: '#fdf4ff', color: '#581c87', border: 'thin', borderColor: '#a855f7' },
    { title: 'He Is Risen', titleFont: 'great-vibes', titlePt: 40, accent: '#7e22ce', frame: WHITE, art: 'cross', message: 'Wishing you the joy and hope of Easter. He is risen indeed!' }),
  T('rel-silent', 'Silent Night', 'Religious', 'banner', 'portrait', { font: 'georgia', background: '#0f172a', color: '#e2e8f0', border: 'none', borderColor: '#d4a017' },
    { title: 'Silent Night, Holy Night', titleFont: 'great-vibes', titlePt: 30, accent: '#fcd34d', frame: { border: '3px solid #d4a017' }, art: 'bethlehem' }),
  T('rel-glory', 'Glory to God', 'Religious', 'trio', 'landscape', { font: 'cinzel', background: '#fffbeb', color: '#78350f', border: 'double', borderColor: '#b8860b' },
    { title: 'Glory to God in the Highest', titleFont: 'cinzel', titlePt: 18, accent: '#9a3412', frame: ROUND, art: 'bethlehem' }),
  // Thank You
  T('ty-thanks', 'Thank You', 'Thank You', 'hero3', 'landscape', { font: 'georgia', background: '#ffffff', color: '#1f2937', border: 'none', borderColor: '#1f2937' },
    { title: 'Thank You', titleFont: 'great-vibes', titlePt: 44, accent: '#be185d', frame: ROUND, art: 'hearts' }),
  T('ty-gratitude', 'With Gratitude', 'Thank You', 'grid4', 'portrait', { font: 'playfair', background: '#f0fdf4', color: '#14532d', border: 'thin', borderColor: '#15803d' },
    { title: 'With Gratitude', titleFont: 'playfair', titlePt: 30, accent: '#15803d', italic: true, frame: WHITE, art: 'olive' }),
  T('ty-bunch', 'Thanks a Bunch', 'Thank You', 'strip', 'portrait', { font: 'trebuchet', background: '#fff7ed', color: '#7c2d12', border: 'none', borderColor: '#ea580c' },
    { title: 'Thanks a Bunch!', titleFont: 'pacifico', titlePt: 30, accent: '#ea580c', frame: ROUND, art: 'blossoms' }),
  T('ty-much', 'Thank You So Much', 'Thank You', 'overlay', 'portrait', { font: 'georgia', background: '#ffffff', color: '#1f2937', border: 'none', borderColor: '#1f2937' },
    { title: 'Thank You|So Much', titleFont: 'dancing', titlePt: 36, accent: '#1f2937', boxFill: '#ffffffe6', art: 'hearts' }),
  T('ty-grateful', 'Grateful for You', 'Thank You', 'five', 'portrait', { font: 'georgia', background: '#fdf2f8', color: '#831843', border: 'none', borderColor: '#db2777' },
    { title: 'Grateful for You', titleFont: 'great-vibes', titlePt: 32, accent: '#be185d', frame: WHITE, art: 'hearts' }),
  T('ty-many', 'Many Thanks', 'Thank You', 'duo', 'landscape', { font: 'cinzel', background: '#1f2937', color: '#f9fafb', border: 'none', borderColor: '#d4a017' },
    { title: 'Many Thanks', titleFont: 'cinzel', titlePt: 30, accent: '#fcd34d', spacing: 0.12, frame: WHITE, art: 'stars' }),
  T('ty-hearts', 'Thank You!', 'Thank You', 'banner', 'portrait', { font: 'georgia', background: '#fff7f7', color: '#7f1d1d', border: 'none', borderColor: '#dc2626' },
    { title: 'Thank You!', titleFont: 'pacifico', titlePt: 34, accent: '#dc2626', frame: ROUND, art: 'hearts' }),
  T('ty-everything', 'Thanks for Everything', 'Thank You', 'trio', 'landscape', { font: 'playfair', background: '#f0f9ff', color: '#0c4a6e', border: 'thin', borderColor: '#0369a1' },
    { title: 'Thanks for Everything', titleFont: 'dancing', titlePt: 32, accent: '#0369a1', frame: WHITE, art: 'blossoms' }),
  // New Year
  T('ny-happy', 'Happy New Year', 'New Year', 'hero3', 'portrait', { font: 'georgia', background: '#111827', color: '#f9fafb', border: 'none', borderColor: '#d4a017' },
    { title: 'Happy New Year', titleFont: 'great-vibes', titlePt: 38, accent: '#fcd34d', frame: { border: '3px solid #d4a017' }, art: 'fireworks', yearBig: true }),
  T('ny-cheers', 'Cheers', 'New Year', 'grid4', 'landscape', { font: 'playfair', background: '#ffffff', color: '#111827', border: 'thin', borderColor: '#b8860b' },
    { title: 'Cheers to {year}', titleFont: 'playfair', titlePt: 28, accent: '#b8860b', frame: ROUND, art: 'sparkler' }),
  T('ny-hello', 'Hello New Year', 'New Year', 'overlay', 'landscape', { font: 'trebuchet', background: '#ffffff', color: '#111827', border: 'none', borderColor: '#111827' },
    { title: 'Hello {year}', titleFont: 'pacifico', titlePt: 36, accent: '#7c3aed', boxFill: '#ffffffe6', art: 'stars' }),
  T('ny-memories', 'New Memories', 'New Year', 'five', 'portrait', { font: 'georgia', background: '#0f172a', color: '#e2e8f0', border: 'none', borderColor: '#d4a017' },
    { title: 'Happy New Year', titleFont: 'cinzel', titlePt: 24, accent: '#fcd34d', spacing: 0.08, frame: WHITE, art: 'sparkler', yearBig: true }),
  T('ny-best', 'Best Wishes', 'New Year', 'strip', 'landscape', { font: 'georgia', background: '#fefce8', color: '#713f12', border: 'double', borderColor: '#b8860b' },
    { title: 'Best Wishes for {year}', titleFont: 'great-vibes', titlePt: 34, accent: '#a16207', frame: WHITE, art: 'fireworks' }),
  T('ny-toast', 'Here’s to the New Year', 'New Year', 'duo', 'portrait', { font: 'cinzel', background: '#1e1b4b', color: '#e0e7ff', border: 'none', borderColor: '#d4a017' },
    { title: 'Here’s to|{year}', titleFont: 'cinzel', titlePt: 26, accent: '#fcd34d', frame: { border: '3px solid #d4a017' }, art: 'stars' }),
  T('ny-sparkle', 'Sparkling New Year', 'New Year', 'banner', 'portrait', { font: 'georgia', background: '#1c1917', color: '#fafaf9', border: 'none', borderColor: '#d4a017' },
    { title: 'Happy {year}', titleFont: 'great-vibes', titlePt: 40, accent: '#fcd34d', frame: { border: '3px solid #d4a017' }, art: 'sparkler' }),
  T('ny-ring', 'Ring It In', 'New Year', 'trio', 'portrait', { font: 'trebuchet', background: '#eef2ff', color: '#312e81', border: 'rounded', borderColor: '#6366f1' },
    { title: 'Ring In {year}', titleFont: 'amatic', titlePt: 40, accent: '#4f46e5', weight: 700, frame: ROUND, art: 'fireworks' }),
];

export const cardTemplateById = (id) => CARD_TEMPLATES.find((t) => t.id === id) ?? null;

// The words on the front: the title, then your names (and the year).
function frontWords(t, orient, year, L) {
  const scale = L.small ? 0.8 : L.tight ? 0.85 : 1;
  const title = t.title.replace(/\{year\}/g, year).split('|');
  const big = { font: t.titleFont, color: t.accent, spacing: t.spacing, italic: t.italic, upper: t.upper, weight: t.weight };
  const list = title.map((s) => [s, Math.round(t.titlePt * scale), big]);
  if (t.verse && !L.tight) list.push([t.verse, Math.round(10 * scale), { italic: true, gap: 0.3 }]);
  list.push(['{{from}}', Math.round(14 * scale), { gap: L.tight ? 0.2 : 0.5 }]);
  if (t.yearBig) list.push([String(year), Math.round(22 * scale), { font: t.titleFont, color: t.accent, spacing: 0.2 }]);
  else if (!/\{year\}/.test(t.title)) list.push([String(year), Math.round(10 * scale), { spacing: 0.3 }]);
  const html = lines(orient, list);
  return L.box ? `<div style="background-color:${t.boxFill};padding:0.5em 0.7em;border-radius:12px">${html}</div>` : html;
}

const spot = (t, [x, y, w, h]) => ({ type: 'photo', x, y, w, h, html: photoHtml({ border: t.frame?.border ?? '', radius: t.frame?.radius ?? '' }) });
const artItem = (src, [x, y, w]) => ({ type: 'image', x, y, w, html: `<img src="${String(src).replace(/"/g, '&quot;')}" alt="" style="display:block;width:100%;height:auto">` });

/**
 * One side of a template as Designer items: side 'front' | 'back' | 'inside', orient 'portrait' |
 * 'landscape'. art: the decoration picture's address. Items as freeHtml takes them.
 */
export function cardSideItems(t, side, orient, { art = '', year = cardYear(t) } = {}) {
  const o = orient === 'landscape' ? 'landscape' : 'portrait';
  const message = t.message ?? MESSAGES[t.id.replace(/^pc-/, '')] ?? MSG[t.theme];
  if (side === 'inside') {
    const [x, y, w] = INSIDE[o];
    return [{ type: 'text', x, y, w, html: lines(o, [['Dear {{greeting}},', 14], [message, 14, { gap: 1 }], ['With love,', 14, { gap: 1.2 }], ['{{from}}', 18, { font: t.titleFont, color: t.accent, gap: 0.2 }]]) }];
  }
  if (side === 'back') {
    const B = BACK[o];
    const out = [];
    if (art) out.push(artItem(art, B.art));
    out.push({ type: 'text', x: B.words[0], y: B.words[1], w: B.words[2], html: lines(o, [[message, 13, { italic: true }]]) });
    out.push(...B.photos.map((p) => spot(t, p)));
    out.push({ type: 'text', x: B.names[0], y: B.names[1], w: B.names[2], html: lines(o, [['{{from}}', 20, { font: t.titleFont, color: t.accent }]]) });
    return out;
  }
  const L = LAYOUTS[t.layout][o];
  const [x, y, w] = L.words;
  return [...L.photos.map((p) => spot(t, p)), { type: 'text', x, y, w, html: frontWords(t, o, year, L) }];
}

/** One side of a template as Designer items, placed on the card (inside its border, if it has one). */
export function cardSideLayout(t, side, orient, opts = {}) {
  const k = t.design.border && t.design.border !== 'none' ? 0.88 : 1;
  const inset = (n) => Math.round((6 * (1 - k) / 0.12 + n * k) * 100) / 100;
  const len = (n) => Math.round(n * k * 100) / 100;
  return cardSideItems(t, side, orient, opts).map((it, i) => ({
    ...it, z: i + 1, x: inset(it.x), y: inset(it.y), w: len(it.w), ...(it.h === undefined ? {} : { h: len(it.h) }),
  }));
}

/** One side of a template as saved HTML, on the given card. */
export function cardSideHtml(t, side, { size = 'card5x7', orient = t.orient, art = '', year } = {}) {
  const shape = cardShape((CARD_MEDIA[size] ?? CARD_MEDIA.card5x7).card, orient);
  return freeHtml({ size, orient, shape, tpl: t.id, items: cardSideLayout(t, side, orient, { art, year }) });
}

/** The template as a design: front (html), back and inside; art: its decoration's address. */
export function cardDesign(t, { art = '', year } = {}) {
  const side = (s) => cardSideHtml(t, s, { art, year });
  return { ...t.design, html: side('front'), back: side('back'), inside: side('inside') };
}
