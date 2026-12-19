/**
 * 七元素与元素反应。倍率参考同类 ARPG 的量级做了简化，
 * 但保留「先附着、再反应、反应吃附着量」的结构。
 */
export const ELEMENTS = {
  anemo: { cn: '风', color: '#79cfae', aura: 1.0 },
  pyro: { cn: '火', color: '#ff7b4a', aura: 1.0 },
  hydro: { cn: '水', color: '#4fc3ff', aura: 1.0 },
  electro: { cn: '雷', color: '#b98cff', aura: 1.0 },
  cryo: { cn: '冰', color: '#9fe8f5', aura: 1.0 },
  geo: { cn: '岩', color: '#f7c14b', aura: 1.0 },
  dendro: { cn: '草', color: '#a5d84a', aura: 1.0 },
  phys: { cn: '物理', color: '#e8e2d8', aura: 0 },
};

const PAIRS = {
  'pyro+hydro': 'vaporize', 'hydro+pyro': 'vaporize',
  'pyro+cryo': 'melt', 'cryo+pyro': 'melt',
  'pyro+electro': 'overload', 'electro+pyro': 'overload',
  'cryo+electro': 'superconduct', 'electro+cryo': 'superconduct',
  'hydro+electro': 'electrocharged', 'electro+hydro': 'electrocharged',
  'hydro+cryo': 'freeze', 'cryo+hydro': 'freeze',
  'anemo+pyro': 'swirl', 'anemo+hydro': 'swirl', 'anemo+electro': 'swirl',
  'anemo+cryo': 'swirl', 'anemo+geo': 'swirl', 'anemo+dendro': 'swirl',
  'pyro+anemo': 'swirl', 'hydro+anemo': 'swirl', 'electro+anemo': 'swirl',
  'cryo+anemo': 'swirl', 'geo+anemo': 'swirl', 'dendro+anemo': 'swirl',
  'geo+pyro': 'crystallize', 'geo+hydro': 'crystallize', 'geo+electro': 'crystallize',
  'geo+cryo': 'crystallize', 'geo+dendro': 'crystallize',
  'pyro+geo': 'crystallize', 'hydro+geo': 'crystallize', 'electro+geo': 'crystallize',
  'cryo+geo': 'crystallize', 'dendro+geo': 'crystallize',
  'pyro+dendro': 'burning', 'dendro+pyro': 'burning',
  'hydro+dendro': 'bloom', 'dendro+hydro': 'bloom',
  'electro+dendro': 'quicken', 'dendro+electro': 'quicken',
};

export const REACTION_INFO = {
  vaporize: { cn: '蒸发', color: '#ff9a5a' },
  melt: { cn: '融化', color: '#ffcf8a' },
  overload: { cn: '超载', color: '#ff6a4a' },
  superconduct: { cn: '超导', color: '#a8c8ff' },
  electrocharged: { cn: '感电', color: '#c39cff' },
  freeze: { cn: '冻结', color: '#9fe8f5' },
  swirl: { cn: '扩散', color: '#8fe0c0' },
  crystallize: { cn: '结晶', color: '#f7c14b' },
  burning: { cn: '燃烧', color: '#ff8a4a' },
  bloom: { cn: '绽放', color: '#b8e86a' },
  quicken: { cn: '激化', color: '#d0f070' },
  shatter: { cn: '碎冰', color: '#cfe9ff' },
};

/** 返回 {reaction, mult, aura, effects} */
export function resolveReaction(auraEl, incomingEl) {
  if (!auraEl || !incomingEl || incomingEl === 'phys') {
    return { reaction: null, mult: 1, aura: incomingEl === 'phys' ? auraEl : incomingEl };
  }
  if (auraEl === incomingEl) return { reaction: null, mult: 1, aura: auraEl };
  const key = auraEl + '+' + incomingEl;
  const name = PAIRS[key];
  if (!name) return { reaction: null, mult: 1, aura: incomingEl };

  switch (name) {
    case 'vaporize':
      // 火打水 2.0，水打火 1.5
      return { reaction: name, mult: incomingEl === 'pyro' ? 2.0 : 1.5, aura: null };
    case 'melt':
      // 火打冰 2.0，冰打火 1.5
      return { reaction: name, mult: incomingEl === 'pyro' ? 2.0 : 1.5, aura: null };
    case 'overload':
      return { reaction: name, mult: 1, aura: null, aoe: { element: 'pyro', base: 620, radius: 3.4 }, knock: 7 };
    case 'superconduct':
      return { reaction: name, mult: 1, aura: null, aoe: { element: 'cryo', base: 380, radius: 3.0 }, debuff: { defDown: 0.4, dur: 12 } };
    case 'electrocharged':
      return { reaction: name, mult: 1, aura: 'electro', dot: { element: 'electro', base: 260, dur: 4, tick: 0.6 } };
    case 'freeze':
      return { reaction: name, mult: 1, aura: 'cryo', freeze: 3.0 };
    case 'swirl':
      return { reaction: name, mult: 1.2, aura: null, spread: auraEl, aoe: { element: auraEl, base: 320, radius: 4.5 } };
    case 'crystallize':
      return { reaction: name, mult: 1, aura: null, shield: 220 };
    case 'burning':
      return { reaction: name, mult: 1, aura: 'pyro', dot: { element: 'pyro', base: 180, dur: 5, tick: 0.5 } };
    case 'bloom':
      return { reaction: name, mult: 1, aura: null, core: true };
    case 'quicken':
      return { reaction: name, mult: 1, aura: 'dendro', bonus: 0.35 };
    default:
      return { reaction: null, mult: 1, aura: incomingEl };
  }
}

/** 防御减伤（同级约 0.5） */
export function defenseMult(attackerLevel = 60, targetLevel = 60, defReduction = 0) {
  const a = attackerLevel + 100;
  return a / (a + (targetLevel + 100) * (1 - defReduction));
}

export function critRoll(critRate = 0.2, critDmg = 1.6, rng = Math.random) {
  if (rng() < critRate) return critDmg;
  return 1;
}
