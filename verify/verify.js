#!/usr/bin/env node
/*
 * 던전 파티클 핵심 수치 검증 스크립트 (게임 파일 밖 로컬 도구)
 *
 * 사용법:
 *   node verify.js                 # git origin/main 최신본 검증 (fetch는 하지 않음)
 *   node verify.js <index.html>    # 지정 파일 검증
 *
 * 항목: 인라인 JS 문법 · 버전 배지 · jsdom 로딩 오류 · 주요 모드 진입 ·
 *       몹·보스 스폰 · 스킬 피해 핵심 수치 · 보스 패턴 판정 핵심 · 세이브 로딩 ·
 *       고저차 시뮬레이션 (절벽 차단 · 계단/다리 통과 · 근접 차단 · 원거리 감소)
 * 종료 코드: 전부 통과 0, 하나라도 실패 1
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');
const { JSDOM } = require('jsdom');

// 로컬 배치(verify/ 옆 repo/)와 저장소 배치(verify/가 repo 안) 모두 지원
const REPO = [path.join(__dirname, '..', 'repo'), path.join(__dirname, '..')]
  .find(p => fs.existsSync(path.join(p, '.git'))) || path.join(__dirname, '..');
const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail: detail || '' });
  } catch (e) {
    results.push({ name, ok: false, detail: String((e && e.message) || e) });
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(actual, expected, what) {
  assert(actual === expected, `${what}: expected ${expected}, got ${actual}`);
}

// ---- 검증 대상 확정: 인자 파일 > origin/main 최신본 > 로컬 파일 ----
function loadTarget() {
  const arg = process.argv[2];
  if (arg) return { html: fs.readFileSync(arg, 'utf8'), source: arg };
  try {
    const html = execSync('git show origin/main:index.html', { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
    const rev = execSync('git rev-parse --short origin/main', { cwd: REPO }).toString().trim();
    return { html, source: `origin/main (${rev})` };
  } catch (e) {
    const p = path.join(REPO, 'index.html');
    return { html: fs.readFileSync(p, 'utf8'), source: p + ' (로컬 폴백)' };
  }
}
const { html, source } = loadTarget();
console.log(`검증 대상: ${source} · ${html.split('\n').length}줄\n`);

// ---- 1. 인라인 JS 문법 ----
check('인라인 JS 문법', () => {
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  assert(scripts.length > 0, '인라인 스크립트가 없음');
  scripts.forEach((code, i) => new vm.Script(code, { filename: `inline-${i}.js` }));
  return `스크립트 ${scripts.length}개 파싱 통과`;
});

// ---- 2. 버전 배지 상수 ----
let badgeLabel = null;
check('버전 배지 상수', () => {
  const v = html.match(/GAME_BUILD_VERSION\s*=\s*'([^']+)'/);
  const n = html.match(/GAME_BUILD_NUMBER\s*=\s*'([^']+)'/);
  assert(v && n, 'GAME_BUILD_VERSION/NUMBER 상수 없음');
  assert(/^v\d+\.\d+\.\d+$/.test(v[1]), `버전 형식 이상: ${v[1]}`);
  badgeLabel = `${v[1]} · BUILD ${n[1]}`;
  return badgeLabel;
});

// ---- jsdom 로딩 (캔버스·오디오·rAF 스텁) ----
const pageErrors = [];
let window = null;
check('jsdom 로딩', () => {
  const dom = new JSDOM(html, {
    url: 'https://example.com/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(w) {
      const ctx = new Proxy({
        canvas: null,
        measureText: () => ({ width: 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createPattern: () => ({}),
        getImageData: (x, y, ww, hh) => ({ data: new Uint8ClampedArray(ww * hh * 4), width: ww, height: hh }),
      }, { get: (t, p) => (p in t ? t[p] : () => {}), set: () => true });
      w.HTMLCanvasElement.prototype.getContext = () => ctx;
      w.AudioContext = class {
        constructor() { this.currentTime = 0; this.destination = {}; this.state = 'running'; }
        createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { value: 0, setValueAtTime() {} } }; }
        createGain() { return { connect() {}, gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} } }; }
        createBuffer() { return {}; }
        createBufferSource() { return { connect() {}, start() {}, stop() {} }; }
        resume() {}
      };
      w.webkitAudioContext = w.AudioContext;
      w.requestAnimationFrame = () => 0;
      w.cancelAnimationFrame = () => {};
      w.addEventListener('error', e => pageErrors.push(String(e.message || e.error)));
    },
  });
  window = dom.window;
  return 'DOM 생성 완료';
});
const ev = code => window.eval(code);

check('페이지 오류 없음', () => {
  assert(window, 'jsdom 로딩 실패로 건너뜀');
  assert(pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  return '오류 0건';
});

check('런타임 배지 일치', () => {
  eq(ev('GAME_BUILD_LABEL'), badgeLabel, 'GAME_BUILD_LABEL');
  return badgeLabel;
});

// ---- 3. 주요 모드 진입 + update/draw ----
for (const mode of ['tutorial', 'horde', 'boss_rush', 'adventure']) {
  check(`모드 진입: ${mode}`, () => {
    ev(`setGameMode('${mode}')`);
    eq(ev('gameMode'), mode, 'gameMode');
    ev('update(0.016)');
    ev('draw()');
    return `player.hp=${ev('player.hp')}`;
  });
}

// ---- 4. 몹·보스 스폰 ----
check('전 몹·보스 스폰', () => {
  ev("setGameMode('tutorial')");
  const types = ev('Object.keys(ENEMY_STATS)');
  assert(types.length >= 30, `ENEMY_STATS 종류 부족: ${types.length}`);
  for (const t of types) {
    ev(`enemies = []; spawnEnemy('${t}', 400, 400)`);
    eq(ev('enemies.length'), 1, `${t} 스폰 수`);
    assert(ev('enemies[0].hp') > 0, `${t} hp 이상`);
    assert(ev('enemies[0].radius') > 0, `${t} radius 이상`);
  }
  const bosses = types.filter(t => ev(`!!ENEMY_STATS['${t}'].isBoss`));
  assert(bosses.length >= 8, `보스 종류 부족: ${bosses.length}`);
  return `총 ${types.length}종 (보스 ${bosses.length}종: ${bosses.join(', ')})`;
});

check('핵심 능력치 기준값', () => {
  // v3.6.1 기준값 — 밸런스 패치로 바뀌면 이 표를 같이 갱신할 것
  const base = {
    goblin: { hp: 85 }, orc: { hp: 180 }, fire_giant: { hp: 340 },
    chimera: { hp: 850, radius: 46 }, death_knight: { hp: 920, radius: 46 },
    hydra: { hp: 960, radius: 70 }, tentacle: { hp: 1020 },
  };
  for (const [t, fields] of Object.entries(base)) {
    for (const [k, v] of Object.entries(fields)) eq(ev(`ENEMY_STATS['${t}'].${k}`), v, `${t}.${k}`);
  }
  eq(ev('BASE_MAX_HP'), 112, 'BASE_MAX_HP');
  return '고블린/오크/불꽃거인/키메라/데스나이트/히드라/텐타클 + 주인공 HP';
});

// ---- 5. 스킬 피해 핵심 수치 ----
check('스킬 피해 핵심 수치', () => {
  // 마검 볼트 분배: 합이 총 피해와 일치해야 한다
  for (const [total, count] of [[100, 3], [97, 5], [1, 4]]) {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += ev(`dpArcaneBoltDamage(${total}, ${i}, ${count})`);
    eq(sum, total, `dpArcaneBoltDamage(${total},${count}) 합`);
  }
  const mult = ev('getCommonDamageMult()');
  assert(Number.isFinite(mult) && mult > 0, `getCommonDamageMult 이상: ${mult}`);
  // damageEnemy: 치명타 끄면 지정 피해 그대로 들어간다
  ev("setGameMode('tutorial'); enemies = []; spawnEnemy('orc', 400, 400)");
  const before = ev('enemies[0].hp');
  ev("damageEnemy(enemies[0], 30, 0, player.x, player.y, { noCrit: true })");
  eq(ev('enemies[0].hp'), before - 30, 'damageEnemy 30 피해');
  return `볼트 분배 합 일치 · 공통 배율 ${mult.toFixed(3)} · 피해 적용 정확`;
});

// ---- 6. 보스 패턴 판정 핵심 ----
check('보스 패턴 판정 핵심', () => {
  // 히드라 머리 뻗기 판정 (v3.5.13 확정: reach 240/260/285 → 판정 끝 258/278/303px)
  for (const reach of [240, 260, 285]) {
    assert(html.includes(`? ${reach}`) || html.includes(`: ${reach}`), `hydraReach ${reach} 없음`);
  }
  assert(/hydraArcSpan/.test(html), 'hydraArcSpan 없음');
  // 부위 분리 보스 포즈/렌더 함수 존재
  for (const fn of ['dpChimeraPose', 'drawChimeraParts', 'dpDeathKnightPose', 'drawDeathKnightParts', 'drawDeathKnightAura', 'drawHydraGroundAura']) {
    eq(ev(`typeof ${fn}`), 'function', fn);
  }
  // 패턴 선택 함수
  eq(ev('typeof pickBossPattern'), 'function', 'pickBossPattern');
  return '히드라 reach 240/260/285 · 부위 분리 렌더 함수 · 패턴 선택';
});

// ---- 7. 세이브 로딩 ----
check('세이브 로딩', () => {
  const keys = [
    'dungeon_particle_adventure_v1', 'dungeon_particle_equipment_codex_v1',
    'dungeon_particle_loadout_v1', 'mercenary_settings_v1',
    'dungeon_particle_highscores_v1', 'dungeon_particle_consumable_slots_v1',
    'dungeon_particle_demon_ending_v1',
  ];
  for (const k of keys) assert(html.includes(k), `세이브 키 없음: ${k}`);
  // 모험 세이브 왕복: 저장 → 로딩 → 값 유지
  ev(`localStorage.setItem(ADV_SAVE_KEY, JSON.stringify({ cleared: { forest: true }, seen: {}, prologue: true, finalAnnounced: false, hero: null, resume: null }))`);
  ev('advLoadProgress()');
  eq(ev('!!advProgress.cleared.forest'), true, 'advProgress.cleared.forest');
  eq(ev('advProgress.prologue'), true, 'advProgress.prologue');
  ev('advSaveProgress()');
  const raw = ev('localStorage.getItem(ADV_SAVE_KEY)');
  assert(raw && JSON.parse(raw).cleared.forest, 'advSaveProgress 왕복 실패');
  // 깨진 세이브는 무시하고 새로 시작 (예외 없음)
  ev(`localStorage.setItem(ADV_SAVE_KEY, '{broken json')`);
  ev('advLoadProgress()');
  return `세이브 키 ${keys.length}종 · 모험 세이브 왕복 · 깨진 데이터 무시`;
});

// ---- 8. 고저차(DPRegionElevation) 시뮬레이션 ----
// 숲 1방(rect · band_river): 절벽 띠 y=780~836, 계단 구간 x=360~612 / 1188~1440,
// 띠 위(y<780)는 tier 1, 아래는 tier 0. 좌표는 1800×1300 방 기준 고정값이다.
function setupElevation() {
  const mode = ev(`(function () {
    setGameMode('adventure');
    WORLD_WIDTH = 1800; WORLD_HEIGHT = 1300;
    advRun = { stageId: 'forest', room: 0, waveIdx: 0, state: 'fight', portal: null, props: [], tier: 0, busy: false };
    advRoomShape = advShapeBuild('rect', 1800, 1300);
    advHaz = { kind: 'forest', isBossRoom: false };
    window._dpCurRoomIsBoss = false; window._dpCurRoomIsMini = false;
    const lay = DPRegionElevation.currentLayout();
    return lay ? lay.mode : null;
  })()`);
  eq(mode, 'band_river', '고저차 레이아웃 모드');
}
const evJson = code => JSON.parse(ev(`JSON.stringify(${code})`));

check('고저차: 절벽 너머 이동 차단', () => {
  setupElevation();
  const r = evJson(`(function () {
    const lay = DPRegionElevation.currentLayout();
    const ent = { x: 900, y: 900 };
    DPRegionElevation.resolve(ent);
    ent.y = 700;
    const blocked = DPRegionElevation.resolve(ent);
    return { x: ent.x, y: ent.y, blocked, cliffPoint: DPRegionElevation.isBlockedPoint(900, 800, lay) };
  })()`);
  eq(r.cliffPoint, true, '절벽 띠 지점 차단');
  eq(r.y, 900, '절벽 너머 이동 후 y (되돌려짐)');
  return `저지대 (900,900)→(900,700) 시도 시 y=${r.y} 유지 · 절벽 지점 차단`;
});

check('고저차: 계단/다리 통과', () => {
  setupElevation();
  const r = evJson(`(function () {
    const lay = DPRegionElevation.currentLayout();
    const ent = { x: 486, y: 900 };
    DPRegionElevation.resolve(ent);
    for (let y = 880; y >= 700; y -= 20) { ent.y = y; DPRegionElevation.resolve(ent); }
    return { x: ent.x, y: ent.y, tier: DPRegionElevation.getTier(ent.x, ent.y),
             gapPoint: DPRegionElevation.isBlockedPoint(486, 800, lay) };
  })()`);
  eq(r.gapPoint, false, '계단 구간 지점 통과');
  eq(r.y, 700, '계단 통과 후 y');
  eq(r.tier, 1, '계단 통과 후 tier');
  return `계단 구간 x=486으로 (486,900)→(486,${r.y}) 통과 · tier ${r.tier}`;
});

check('고저차: 높이 다른 근접 피해 차단', () => {
  setupElevation();
  const r = evJson(`DPRegionElevation.filterDamage(100, 900, 900, { x: 900, y: 700 }, false, true)`);
  eq(r.block, true, 'filterDamage 근접 block');
  eq(r.dmg, 0, 'filterDamage 근접 dmg');
  return '저지대→고지대 근접 100 피해가 block · dmg 0';
});

check('고저차: 원거리 피해 감소 (0.70배)', () => {
  setupElevation();
  const r = evJson(`DPRegionElevation.filterDamage(100, 900, 900, { x: 900, y: 700 }, true, true)`);
  eq(r.block, false, 'filterDamage 원거리 block');
  eq(r.dmg, 70, 'filterDamage 원거리 dmg (100×0.70)');
  return '저지대→고지대 원거리 100 → 70 (0.70배)';
});

check('고저차: 같은 높이 근접 피해 통과', () => {
  setupElevation();
  const r = evJson(`DPRegionElevation.filterDamage(100, 900, 900, { x: 950, y: 920 }, false, true)`);
  eq(r.block, false, 'filterDamage 같은 높이 block');
  eq(r.dmg, 100, 'filterDamage 같은 높이 dmg');
  ev("setGameMode('tutorial')");
  return '같은 tier 근접 100 피해 그대로 통과';
});

// ---- 결과 출력 ----
let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} 통과${failed ? ` · 실패 ${failed}건` : ''}`);
process.exit(failed ? 1 : 0);
