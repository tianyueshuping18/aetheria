/**
 * 角色数据。全部原创角色，元素 / 武器类型 / 数值区间参考同类开放世界 ARPG。
 * atk 为 60 级基准攻击力（实际伤害 = atk * 倍率 * 各种加成）。
 */
export const CHARACTERS = [
  {
    id: 'kael', name: '凯尔', title: '风咏者', element: 'anemo', weapon: 'sword', rarity: 5,
    hp: 1180, atk: 92, scale: 1.0,
    palette: { hair: '#ece6d8', cloth: '#2f6f63', accent: '#e7c98a', skin: '#f6d9c4', eyes: '#79cfae', trim: '#f2e6c8' },
    skill: { name: '风之刃', cd: 6.5, castTime: 0.62, mult: 2.3, radius: 6.5, kind: 'cone', desc: '挥出风刃，将面前的敌人牵引并造成风元素伤害。' },
    burst: { name: '风暴之眼', energy: 60, castTime: 1.2, mult: 0.95, radius: 8, dur: 4.5, tick: 0.5, desc: '制造持续吸附敌人的风暴，不断造成风元素伤害。' },
    blurb: '来自风起之地的游侠，把风当作第二位老师。',
  },
  {
    id: 'rinne', name: '凛音', title: '烬火歌者', element: 'pyro', weapon: 'catalyst', rarity: 5,
    hp: 1020, atk: 105, scale: 1.0,
    palette: { hair: '#c8483a', cloth: '#8f2f2b', accent: '#ffcf8a', skin: '#f7d2bb', eyes: '#ff9a5a', trim: '#ffe6c2' },
    skill: { name: '燎原·火球', cd: 5.5, castTime: 0.6, mult: 2.6, radius: 4.2, kind: 'projectile', desc: '掷出会爆裂的火球，造成范围火元素伤害。' },
    burst: { name: '陨星雨', energy: 60, castTime: 1.3, mult: 1.4, radius: 5, dur: 3.6, tick: 0.6, desc: '召来六枚陨星，连续轰击前方区域。' },
    blurb: '在歌剧院后台写诗，在战场前台放火。',
  },
  {
    id: 'mira', name: '米拉', title: '潮汐之弦', element: 'hydro', weapon: 'bow', rarity: 4,
    hp: 1100, atk: 88, scale: 0.98,
    palette: { hair: '#5fa8d8', cloth: '#2b5f8f', accent: '#cfe9f7', skin: '#f7dccb', eyes: '#62c8ff', trim: '#eaf7ff' },
    skill: { name: '潮汐箭雨', cd: 7.0, castTime: 0.55, mult: 0.85, radius: 6, kind: 'rain', dur: 5.5, tick: 0.75, heal: 26, desc: '降下水箭之雨，持续造成水元素伤害并回复队伍生命。' },
    burst: { name: '碧海潮生', energy: 60, castTime: 1.15, mult: 4.2, radius: 9, kind: 'wave', desc: '卷起巨浪横扫战场，造成大量水元素伤害并治疗全队。' },
    blurb: '信条：箭要准，雨要温柔。',
  },
  {
    id: 'yuki', name: '雪见', title: '霜华剑影', element: 'cryo', weapon: 'sword', rarity: 4,
    hp: 1120, atk: 96, scale: 0.96,
    palette: { hair: '#e2edf4', cloth: '#7fa8c0', accent: '#ffffff', skin: '#fbe4d8', eyes: '#a8e8ff', trim: '#dff2ff' },
    skill: { name: '霜华斩', cd: 6.0, castTime: 0.5, mult: 2.8, radius: 5.5, kind: 'cone', freeze: 2.6, desc: '向前突进并斩出霜华，冻结命中的敌人。' },
    burst: { name: '凛冬领域', energy: 60, castTime: 1.1, mult: 3.8, radius: 9, kind: 'nova', freeze: 3.2, desc: '展开暴雪领域，冻结范围内所有敌人。' },
    blurb: '说话很少，剑很快。',
  },
  {
    id: 'volt', name: '沃尔特', title: '雷牙', element: 'electro', weapon: 'polearm', rarity: 4,
    hp: 1080, atk: 99, scale: 1.02,
    palette: { hair: '#6b4fa8', cloth: '#3a2a5e', accent: '#c9a7ff', skin: '#e8c9b6', eyes: '#b98cff', trim: '#e0d0ff' },
    skill: { name: '雷牙突', cd: 5.0, castTime: 0.45, mult: 3.0, radius: 4.5, kind: 'dash', desc: '化作雷电突进，对路径上的敌人造成雷元素伤害。' },
    burst: { name: '雷牢', energy: 60, castTime: 1.1, mult: 1.05, radius: 7.5, dur: 5, tick: 0.5, desc: '布下雷电场，持续电击其中的敌人。' },
    blurb: '他把长枪当避雷针用，效果意外地好。',
  },
  {
    id: 'terra', name: '泰拉', title: '磐岩守誓', element: 'geo', weapon: 'claymore', rarity: 5,
    hp: 1300, atk: 110, scale: 1.06,
    palette: { hair: '#c79a5a', cloth: '#7a5230', accent: '#ffd479', skin: '#e9c6a8', eyes: '#f7c14b', trim: '#ffe9b8' },
    skill: { name: '磐石壁', cd: 8.0, castTime: 0.65, mult: 2.0, radius: 5, kind: 'shield', shield: 420, desc: '升起岩壁，造成岩元素伤害并为队伍附加护盾。' },
    burst: { name: '天崩', energy: 60, castTime: 1.25, mult: 5.2, radius: 9.5, kind: 'nova', desc: '砸碎大地，造成巨额岩元素伤害并产生结晶护盾。' },
    blurb: '誓言刻在石头上，石头比人活得久。',
  },
  {
    id: 'sylph', name: '希尔芙', title: '森语', element: 'dendro', weapon: 'catalyst', rarity: 4,
    hp: 1150, atk: 94, scale: 0.97,
    palette: { hair: '#8fc45a', cloth: '#3f6b2f', accent: '#d9f0a0', skin: '#f3d6be', eyes: '#a5d84a', trim: '#eaf7c8' },
    skill: { name: '种子炸弹', cd: 6.0, castTime: 0.55, mult: 2.2, radius: 4.5, kind: 'bloom', desc: '撒下会爆炸的种子，造成草元素伤害并留下草原核。' },
    burst: { name: '森罗万象', energy: 60, castTime: 1.15, mult: 3.0, radius: 8, kind: 'nova', heal: 60, desc: '让大地瞬间生长，治疗全队并造成草元素伤害。' },
    blurb: '随身携带一整个花园，只是她自己也不知道种子从哪来。',
  },
  {
    id: 'zephyr', name: '泽菲尔', title: '苍穹之翼', element: 'anemo', weapon: 'bow', rarity: 4,
    hp: 1060, atk: 90, scale: 0.99,
    palette: { hair: '#d8d0a8', cloth: '#5f7f6f', accent: '#cfe9d9', skin: '#f0d4bf', eyes: '#9fe0c0', trim: '#e8f5ec' },
    skill: { name: '风羽三连', cd: 6.0, castTime: 0.5, mult: 0.95, radius: 3.5, count: 3, kind: 'volley', desc: '射出三支风羽，命中后产生扩散。' },
    burst: { name: '苍穹之翼', energy: 60, castTime: 1.2, mult: 3.6, radius: 8.5, kind: 'nova', desc: '展开风翼，将周围敌人卷入高空并造成风元素伤害。' },
    blurb: '她的箭比风先到，风只好追着她跑。',
  },
];

export const STARTERS = ['kael', 'rinne', 'mira', 'yuki'];
export const GACHA_POOL = CHARACTERS;

export const ELEMENT_CN = {
  anemo: '风', pyro: '火', hydro: '水', electro: '雷', cryo: '冰', geo: '岩', dendro: '草', phys: '物理',
};
export const WEAPON_CN = { sword: '单手剑', claymore: '双手剑', polearm: '长柄武器', bow: '弓', catalyst: '法器' };
