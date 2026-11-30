import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CALL_GROUND, CALL_LID_LOOP, isDarkPage } from '../src/lib/voice/callTheme.mjs';
import { FULL_BODY_COLORS } from '../src/lib/voice/fullBodyModel.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../src/components/LiveVoiceCall.module.css');
// The first rule holds the day colours, the rule keyed on the site's night class holds the others.
const block = selector => {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `${selector} is styled`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
};
const token = (rule, name) => rule.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
const day = block('.call {');
const night = block(':global(body.dark-skin) .call');

test('the floor under Mr. Pot is one colour in the scene and in the window, by day and by night', () => {
  assert.equal(token(day, '--vc-floor'), CALL_GROUND.light.floor);
  assert.equal(token(night, '--vc-floor'), CALL_GROUND.dark.floor);
  assert.notEqual(CALL_GROUND.light.floor, CALL_GROUND.dark.floor);
  const scene = read('../src/lib/voice/callScene.mjs');
  assert.match(scene, /CALL_GROUND\.dark : CALL_GROUND\.light/, 'the scene paints the ground from the shared colours');
  assert.match(scene, /theme\(night\)/, 'the scene can be repainted while a call is open');
  const stage = read('../src/components/VoiceCallStage.js');
  assert.match(stage, /createCallScene\(canvas\.current, \{ onFailure: fallback, dark: isDarkPage\(\) \}\)/, 'a call opened at night starts dark');
  assert.match(stage, /new MutationObserver\(\(\) => \{\s+if \(isDarkPage\(\) === night\) return;\s+night = !night; scene\.current\?\.theme\(night\);/, 'the stage follows the site switch');
});

// Relative luminance of a #rrggbb colour, and the contrast between two (WCAG).
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

test('the loop on his lid can be seen against the wall by day and by night', () => {
  // By day it is the model's own ink. At night ink on the night wall is all but invisible.
  assert.equal(CALL_LID_LOOP.light, FULL_BODY_COLORS.ink);
  assert.ok(contrast(CALL_LID_LOOP.light, token(day, '--vc-wall')) >= 7, 'ink reads on the paper wall');
  assert.ok(contrast(FULL_BODY_COLORS.ink, token(night, '--vc-wall')) < 1.5, 'the reason for the night colour');
  assert.ok(contrast(CALL_LID_LOOP.fill, token(night, '--vc-wall')) >= 7, 'at night the solid metal knob reads on the night wall');
  const scene = read('../src/lib/voice/callScene.mjs');
  assert.match(scene, /const lidLoop = model\.lid\.getObjectByName\('LoopKnob'\);/);
  assert.match(scene, /if \(lidFill\) lidFill\.visible = night;/, 'solid at night, open by day');
  assert.match(scene, /lidLoop\?\.material\.color\.set\(night \? CALL_LID_LOOP\.dark : CALL_LID_LOOP\.light\);/, 'painted with the ground, so a switch during a call repaints it');
  assert.match(read('../src/lib/voice/fullBodyModel.mjs'), /solid\(lid, 'LoopKnob', [^\n]+, ink, \{ outline: 0, shaded: false \}\)/, 'the loop has a material of its own');
  // The still picture shown before the 3D scene is ready has the white loop laid over it at night
  // only. The two pictures line up because they are the same size and are laid out the same way.
  assert.equal(token(day, '--vc-still-loop'), '0');
  assert.equal(token(night, '--vc-still-loop'), '1');
  assert.match(css, /\.stillLoop \{ opacity: var\(--vc-still-loop\); \}/);
  const stage = read('../src/components/VoiceCallStage.js');
  const pictures = [...stage.matchAll(/<Image className=\{(.+?)\} src="([^"]+)" layout="fill" objectFit="contain" unoptimized alt="" \/>/g)];
  assert.deepEqual(pictures.map(match => match[2]), ['/assets/images/mr-pot-tour-guide.png', '/assets/images/mr-pot-lid-loop-night.png']);
  assert.match(pictures[1][1], /styles\.fallback\} \$\{styles\.stillLoop/);
  const size = path => { const png = readFileSync(new URL(`../public${path}`, import.meta.url)); return [png.readUInt32BE(16), png.readUInt32BE(20)]; };
  assert.deepEqual(size(pictures[1][2]), size(pictures[0][2]));
});

test('night mode restyles every colour the day theme sets', () => {
  const names = rule => [...rule.matchAll(/(--vc-[a-z-]+):/g)].map(match => match[1]);
  const fixed = ['--vc-top', '--vc-rest'];
  for (const name of names(day).filter(name => !fixed.includes(name))) {
    assert.ok(token(night, name), `${name} has a night value`);
    assert.notEqual(token(night, name), token(day, name), `${name} differs at night`);
  }
  assert.match(css, /:global\(\.dark\) \.call/, 'a page-level dark class is honoured like in the chat window');
  assert.equal(/#[0-9a-f]{3,8}|rgba?\(/i.test(css.slice(css.indexOf('@keyframes arrive'), css.indexOf('/* The admin'))
    .replace(/--call-button-color: #fff/g, '').replace(/rgba\(20, 24, 28, 0\.0\d\)/g, '').replace(/#000/g, '')), false,
  'component rules take their colours from the theme, not from fixed values');
});

test('the page theme is read from the site switch', () => {
  const page = (bodyClass, match = false) => ({ body: { classList: { contains: name => bodyClass.split(' ').includes(name) } }, querySelector: () => (match ? {} : null) });
  assert.equal(isDarkPage(page('home page light-skin')), false);
  assert.equal(isDarkPage(page('dark-skin')), true);
  assert.equal(isDarkPage(page('', true)), true);
  assert.equal(isDarkPage(null), false);
});

test('the window keeps the size the page and its checks rely on', () => {
  assert.match(day, /width: 380px;[^}]*height: 580px;/);
  assert.match(css, /\.call\[data-collapsed="true"\] \{ height: 68px; grid-template-rows: 68px;/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.call, \.call \*/, 'motion can be switched off');
});
