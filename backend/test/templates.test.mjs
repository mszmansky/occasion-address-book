import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TEMPLATES, TEMPLATE_THEMES, templateDesign, artFile, artSvg, templateById } from '../../frontend/invite-templates.js';
import { FONTS, BORDERS, fontLink, renderDesign } from '../../frontend/design-core.js';
import { cleanDesignHtml } from '../src/lib/sanitize.mjs';

test('every theme has templates, each a normal design', () => {
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const theme of TEMPLATE_THEMES) assert.ok(TEMPLATES.filter((t) => t.theme === theme).length >= 8, theme);
  for (const t of TEMPLATES) {
    assert.ok(TEMPLATE_THEMES.includes(t.theme), t.id);
    const d = templateDesign(t, 'https://cards.example.com/media/abc.png');
    assert.ok(FONTS.some((f) => f.key === d.font), t.id);
    assert.ok(BORDERS.some((b) => b.key === d.border), t.id);
    for (const c of [d.background, d.color, d.borderColor]) assert.match(c, /^#[0-9a-f]{6}$/i, t.id);
    assert.match(d.html, /\{\{greeting\}\}/, t.id);
    assert.match(d.html, /\{\{from\}\}/, t.id);
    // Saving it keeps it as it is: the API's cleaning removes no tag or style.
    const clean = cleanDesignHtml(d.html);
    const styles = (h) => [...h.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
    const tags = (h) => [...h.matchAll(/<(\w+)/g)].map((m) => m[1]);
    assert.deepEqual(styles(clean), styles(d.html), t.id);
    assert.deepEqual(tags(clean), tags(d.html), t.id);
    assert.ok(fontLink(d).includes('fonts.googleapis.com'), `${t.id} loads its title font`);
    // The picture: an image file in frontend/art, or a drawing.
    if (artFile(t)) assert.ok(existsSync(new URL(`../../frontend/${artFile(t)}`, import.meta.url)), `${t.id} picture file`);
    else assert.match(artSvg(t, 3), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+" width="\d+" height="\d+">/, t.id);
    assert.ok(renderDesign(d, { greeting: 'Kim & Joe', from: 'Mike' }).includes('Kim &amp; Joe'), t.id);
  }
  assert.equal(templateById('nope'), null);
});

test('photo card templates: every side of each, both ways round, survives saving', async () => {
  const { CARD_TEMPLATES, CARD_THEMES, CARD_MEDIA, cardDesign, cardSideHtml, cardSideLayout, cardArtSvg, cardTemplateById, cardYear } = await import('../../frontend/card-templates.js');
  const { photoHtml } = await import('../../frontend/layout-core.js');
  assert.equal(new Set(CARD_TEMPLATES.map((t) => t.id)).size, CARD_TEMPLATES.length);
  for (const theme of CARD_THEMES) assert.ok(CARD_TEMPLATES.filter((t) => t.theme === theme).length >= 8, theme);
  const styles = (h) => [...h.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
  const tags = (h) => [...h.matchAll(/<(\w+)/g)].map((m) => m[1]);
  for (const t of CARD_TEMPLATES) {
    assert.ok(!TEMPLATES.some((x) => x.id === t.id), `${t.id} is not also an invitation template`);
    assert.equal(cardTemplateById(t.id), t);
    const d = cardDesign(t, { art: 'https://cards.example.com/media/abc.png', year: 2026 });
    assert.ok(FONTS.some((f) => f.key === d.font), t.id);
    assert.ok(BORDERS.some((b) => b.key === d.border), t.id);
    assert.ok(fontLink(d).includes('fonts.googleapis.com'), `${t.id} loads its title font`);
    assert.match(d.html, /\{\{from\}\}/, t.id);
    assert.match(d.inside, /\{\{greeting\}\}/, t.id);
    assert.ok((d.html.match(/data-item="photo"/g) ?? []).length >= 1, `${t.id} has photo spots`);
    for (const orient of ['portrait', 'landscape']) for (const side of ['front', 'back', 'inside']) {
      const html = cardSideHtml(t, side, { orient, art: 'https://cards.example.com/media/abc.png' });
      const clean = cleanDesignHtml(html);
      assert.deepEqual(styles(clean), styles(html), `${t.id} ${orient} ${side}`);
      assert.deepEqual(tags(clean), tags(html), `${t.id} ${orient} ${side}`);
      assert.match(clean, new RegExp(`data-tpl="${t.id}"`));
      // Everything stays on the card.
      for (const it of cardSideLayout(t, side, orient)) {
        assert.ok(it.x >= 0 && it.y >= 0 && it.x + it.w <= 100.01 && (it.h === undefined || it.y + it.h <= 100.01), `${t.id} ${orient} ${side} ${it.type}`);
      }
    }
    assert.match(cardArtSvg(t, 2), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+"/, t.id);
  }
  // Every template has its own words on the back.
  const backWords = CARD_TEMPLATES.map((t) => /font-style:italic">([^<]*)/.exec(cardSideHtml(t, 'back', {}))[1]);
  assert.equal(new Set(backWords).size, CARD_TEMPLATES.length);
  assert.equal(cardYear({ theme: 'New Year' }, new Date('2026-12-07T12:00:00')), 2027);
  assert.equal(cardYear({ theme: 'Christmas' }, new Date('2026-12-07T12:00:00')), 2026);
  assert.ok(CARD_MEDIA.folded.folded);
  // A filled photo spot keeps its crop when saved.
  const filled = photoHtml({ src: 'https://x.example/p.jpg', px: 20.5, py: 30, zoom: 1.4, radius: '50%', border: '4px solid #ffffff' });
  assert.deepEqual(styles(cleanDesignHtml(filled)), styles(filled));
});
