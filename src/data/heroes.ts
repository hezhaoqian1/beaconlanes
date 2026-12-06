import { deepFreeze } from './deepFreeze';
import { MAX_HERO_LEVEL } from './types';
import type { HeroBuildPath, HeroDefinition, HeroId, SkillSlot } from './types';

/**
 * 技能自动解锁/强化等级里程碑（1~15 级）：
 * - Q / W：1 级 1 阶，4 级 2 阶，9 级 3 阶
 * - E：2 级解锁 1 阶，9 级 2 阶
 * - R：6 级解锁 1 阶，12 级 2 阶质变强化
 */
const SKILL_RANK_MILESTONES_RAW: Record<SkillSlot, readonly number[]> = {
  Q: [1, 4, 9],
  W: [1, 4, 9],
  E: [2, 9],
  R: [6, 12],
};

export const SKILL_RANK_MILESTONES: Readonly<Record<SkillSlot, readonly number[]>> =
  deepFreeze(SKILL_RANK_MILESTONES_RAW);

const HERO_DEFINITIONS: readonly HeroDefinition[] = [
  {
    id: 'ironwall',
    name: '铁壁',
    title: '磐石卫',
    role: 'tank',
    signatureColor: '#C89B54',
    accentColor: '#F3D08A',
    silhouette: 'shield',
    oneLineRole: '重盾护塔群嘲定身，最稳前排抗压',
    difficulty: 1,
    recommendedPairing: {
      companionHeroIds: ['windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      synergyReason: '自己前排控住兵潮，风翎稳杀首领、星火群清小怪。',
    },
    summary: '稳守兵线的重盾铁壁，擅长顶盾聚怪、贴塔分担护盾并用大招将整波夜潮钉死在阵前。',
    strengths: [
      '群体嘲讽与大范围定身，能为塔与脆皮队友争取整段输出窗口',
      '靠近防御塔施放玄甲壁垒可同步护塔，抗压守线容错率极高',
      '受击叠层反震，面对人海波次越扛越稳',
    ],
    tradeoff: '移动速度偏慢、缺乏远程消耗与单体秒杀能力，跨路支援依赖提早转线。',
    baseStats: {
      maxHp: 690,
      maxMana: 300,
      hpRegen: 6.8,
      manaRegen: 5.5,
      attackDamage: 56,
      abilityPower: 0,
      armor: 30,
      magicResist: 23,
      attackSpeed: 0.78,
      attackRange: 82,
      moveSpeed: 178,
      radius: 22,
    },
    growthStats: {
      maxHp: 60,
      maxMana: 24,
      hpRegen: 0.55,
      manaRegen: 0.4,
      attackDamage: 4.2,
      abilityPower: 0,
      armor: 2.8,
      magicResist: 1.4,
      attackSpeed: 0.02,
    },
    passive: {
      id: 'ironwall_passive',
      name: '磐岩承压',
      summary: '受伤害叠「岩契」（1~9 层每层 +1% 减伤）；叠满 10 层震出岩波伤害减速并清空获盾。',
      detail:
        '每次承受伤害叠加 1 层「岩契」（1~9 层每层提供 +1% 伤害减免，持续 5 秒）。叠满 10 层时立即震出半径 190 码的范围岩波，造成基于最大生命值的物理伤害并减速敌军 30% 持续 1.5 秒，随后清空层数并获得持续 4 秒的护盾。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'ironwall_q',
        name: '裂垣震步',
        targetType: 'direction',
        summary: '顶盾短突进击退聚拢沿途敌人；命中不少于 3 名敌人返还 35% 冷却。',
        detail:
          '沿指定方向顶盾冲锋 260 码，对沿途敌人造成物理伤害并将其向终点击退聚拢。若单次冲锋命中至少 3 名敌人，立即返还 35% 冷却时间。',
        whenToCast:
          '敌方前排与攻城车分散推进，或需要把至少 3 名敌军撞聚到防御塔与队友范围技落点时。',
        whenNotToCast:
          '仅有 1~2 只残血杂兵时不要随意交 Q（拿不到 35% 减冷却且会暴露侧翼）。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [45, 50, 55],
        cooldown: [9, 8, 7],
        range: 260,
        radius: 120,
        width: 110,
        damageType: 'physical',
        baseValues: [54, 80, 110],
        adRatio: 0.38,
        hpRatio: 0.03,
        upgradeNote: '1/4/9 级强化：提升冲锋震击伤害并缩短冷却时间。',
      },
      W: {
        slot: 'W',
        id: 'ironwall_w',
        name: '玄甲壁垒',
        targetType: 'self',
        summary: '获最大生命值比例护盾与 3.5 秒减伤；260 码内有我方防御塔时同步为其套上 40% 等额护盾。',
        detail:
          '举盾张开玄甲壁垒，自身获得基础值外加 6% 最大生命值的护盾，并在 3.5 秒内获得 12% 伤害减免。若 260 码内存在我方防御塔，同时为最近的一座防御塔套上 40% 等额护盾。',
        whenToCast:
          '即将吃下自爆兵、首领重捶，或贴近残血防御塔 260 码内同步分担护盾时。',
        whenNotToCast:
          '清完波次或仅受零星远程兵消耗时不要早开，避免硬吃爆发时护盾进入冷却。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [55, 60, 65],
        cooldown: [15.5, 14, 12.5],
        range: 260,
        radius: 260,
        duration: [3.5, 3.5, 3.5],
        baseValues: [70, 106, 142],
        hpRatio: 0.06,
        upgradeNote: '1/4/9 级强化：提高基础护盾厚度并缩短冷却时间。',
      },
      E: {
        slot: 'E',
        id: 'ironwall_e',
        name: '战吼聚潮',
        targetType: 'self',
        summary: '范围嘲讽 2.0/2.8 秒强制敌军攻击自己，并削弱其护甲。',
        detail:
          '发出震慑战吼，对半径 220 码内敌军造成物理伤害，强制嘲讽 2.0/2.8 秒迫使其攻击自己，并在 4 秒内削弱目标 18%/28% 护甲。',
        whenToCast:
          '攻城车、迅捷精英绕过自己直扑防御塔，或队友脆皮被近身需要强拉仇恨时。',
        whenNotToCast:
          '敌军本就在攻击自己且周围无攻塔或切后排威胁时留住 E 应对突发漏兵。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [60, 70],
        cooldown: [15, 13],
        range: 220,
        radius: 220,
        duration: [2.0, 2.8],
        damageType: 'physical',
        baseValues: [42, 72],
        hpRatio: 0.02,
        upgradeNote: '2/9 级强化：延长嘲讽至 2.8 秒，提高战吼伤害与破甲幅度。',
      },
      R: {
        slot: 'R',
        id: 'ironwall_r',
        name: '千钧封岳',
        targetType: 'self',
        summary: '大范围封印岩圈定身一整波敌军 3.0/3.8 秒并持续震伤；12 级结束时追加二次引爆。',
        detail:
          '重踏阵前升起半径 300 码的封印岩圈，将圈内整波敌军定身 3.0/3.8 秒并持续造成物理震伤。12 级（2 阶）时岩圈结束瞬间追加二次引爆震击，额外造成 50% 等额范围物理伤害与短暂减速。',
        whenToCast:
          '一整波密集夜潮（含分裂精英或首领）踏入防御塔火力网、准备接队友范围爆发连控时。',
        whenNotToCast:
          '零散先头部队刚露面或队友核心 AoE 均在冷却时不要急放。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [100, 110],
        cooldown: [50, 42],
        range: 300,
        radius: 300,
        duration: [3.0, 3.8],
        damageType: 'physical',
        baseValues: [120, 195],
        adRatio: 0.38,
        hpRatio: 0.055,
        upgradeNote: '6/12 级强化：延长定身至 3.8 秒并提升震伤，12 级结束时追加二次引爆震击。',
      },
    },
    recommendedItems: [
      'steadfast_treads',
      'fortress_cuirass',
      'warden_mantle',
      'bastion_aegis',
    ],
    buildPaths: [
      {
        id: 'ironwall_bulwark',
        name: '玄甲镇岳',
        playstyleTag: '重装·纯坦',
        accentColor: '#C89B54',
        summary: '坚步反甲叠高额双抗与韧性，正面硬扛夜潮集火并反震消耗近战兵群。',
        items: [
          'steadfast_treads',
          'fortress_cuirass',
          'warden_mantle',
          'bastion_aegis',
        ],
        synergyDoctrines: [
          'quartermaster_rebate',
          'ult_aftershock',
          'woodland_ambush',
        ],
      },
      {
        id: 'ironwall_bastion_aura',
        name: '传令祝祷',
        playstyleTag: '护塔·盾辅',
        accentColor: '#60A5FA',
        summary: '传令提速防塔配祝祷炉 36% 冷却，显著放大玄甲壁垒护塔盾量与友军攻速。',
        items: [
          'beacon_horn',
          'beacon_censer',
          'warden_mantle',
          'bastion_aegis',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'fortify_craft',
          'beacon_resonance',
          'companion_protocol',
        ],
      },
    ],
  },

  {
    id: 'tidebreaker',
    name: '断潮客',
    title: '逆浪孤锋',
    role: 'fighter',
    signatureColor: '#E67E22',
    accentColor: '#FFBA7A',
    silhouette: 'blade',
    oneLineRole: '残血越战越猛，反震破盾单守强线',
    difficulty: 4,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      synergyReason: '铁壁顶线分压、灯语护盾救急，残血反打容错拉满。',
    },
    summary: '以血换攻的孤锋战士，越残血越凶悍，凭借蓄势反震吸血与贯路大招单人撕裂正面兵潮。',
    strengths: [
      '低血量时获得高额增伤与攻速，正面残血反打与单守一路能力突出',
      '大招可直接击碎玄冥盾卫正面减伤并横扫整条兵线',
      '锁刃可拉近精英与首领，兼具持续回血与技能循环',
    ],
    tradeoff: '高输出依赖压低自身血线，若架势时机失误或遭连续控制易被瞬秒。',
    baseStats: {
      maxHp: 635,
      maxMana: 280,
      hpRegen: 4.0,
      manaRegen: 5.2,
      attackDamage: 62,
      abilityPower: 0,
      armor: 26,
      magicResist: 22,
      attackSpeed: 0.86,
      attackRange: 86,
      moveSpeed: 194,
      radius: 20,
    },
    growthStats: {
      maxHp: 57,
      maxMana: 22,
      hpRegen: 0.5,
      manaRegen: 0.38,
      attackDamage: 4.4,
      abilityPower: 0,
      armor: 2.6,
      magicResist: 1.6,
      attackSpeed: 0.02,
    },
    passive: {
      id: 'tidebreaker_passive',
      name: '孤舟逆潮',
      summary: '每损失 1% 最大生命值获 +0.5% 伤害与 +0.28% 攻速（上限 70% 已损血）。',
      detail:
        '陷入险境反而刀势愈烈：每损失 1% 最大生命值，获得 +0.5% 全伤害加成与 +0.28% 攻击速度；当已损生命值达到 70% 时触及上限（+35% 伤害、+19.6% 攻速）。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'tidebreaker_q',
        name: '踏浪斩',
        targetType: 'direction',
        summary: '向前挥刃突进扇形斩击；命中后 3 秒内可零蓝耗释放二段「回潮斩」斩杀低血目标。',
        detail:
          '向前按光标距离突进 80~250 码并挥出扇形横斩造成物理伤害。命中任意敌人后 3 秒内可零法力消耗释放二段「回潮斩」，回旋斩击周围并对 35% 生命值以下敌人造成额外 30% 斩杀伤害。',
        whenToCast:
          '切入残血兵群或精英身侧，确保一段命中以解锁零蓝耗二段回潮斩收割。',
        whenNotToCast:
          '一段必然挥空或前方堆满未引爆的自爆兵时不要盲目突进。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [40, 45, 50],
        cooldown: [9.5, 8.5, 7.5],
        range: 250,
        radius: 135,
        width: 130,
        duration: [3, 3, 3],
        damageType: 'physical',
        baseValues: [50, 75, 102],
        adRatio: 0.45,
        upgradeNote: '1/4/9 级强化：提升踏浪斩与二段回潮斩伤害，缩短冷却。',
      },
      W: {
        slot: 'W',
        id: 'tidebreaker_w',
        name: '饮潮架势',
        targetType: 'self',
        summary: '1.5 秒蓄势减伤 20%，记录期间承受伤害的 14% 于结束时反震周围并按阶梯回血（60%/80%/100%）。',
        detail:
          '摆出 1.5 秒饮潮架势获得 20% 伤害减免，同时记录期间承受伤害的 14%。架势结束时爆发气浪反震半径 190 码内敌人，造成基础值加记录值的物理伤害，并按 1/2/3 阶回复记录值的 60%/80%/100% 生命。',
        whenToCast:
          '预判首领重击、自爆体爆炸或被精英集火前的 1.5 秒内开启，吃满蓄势反震回血。',
        whenNotToCast:
          '周围无人攻击自己或敌人已交完爆发技能时不要空开，白白浪费保命回血窗。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [45, 50, 55],
        cooldown: [15.5, 14, 12.5],
        range: 190,
        radius: 190,
        duration: [1.5, 1.5, 1.5],
        damageType: 'physical',
        baseValues: [54, 82, 112],
        adRatio: 0.39,
        upgradeNote: '1/4/9 级强化：提高基础反震伤害与蓄势回血比例（60%→80%→100%），缩短冷却。',
      },
      E: {
        slot: 'E',
        id: 'tidebreaker_e',
        name: '断流锁刃',
        targetType: 'direction',
        summary: '直线掷刃穿透减速；命中精英/首领/攻城车/夜幕巨兽将其拉近并标记「裂浪」3 秒（普攻回血并缩减 Q 冷却）。',
        detail:
          '沿直线掷出锁刃穿透 380 码路径造成物理伤害并减速 30%/40%。若命中精英、首领、攻城车或夜幕巨兽，将其拉近至身前并附加 3 秒「裂浪」印记：普攻被标记目标时回复生命并缩短 Q 技能 0.6 秒冷却。',
        whenToCast:
          '精英、攻城车或漏网快兵准备绕过自己冲塔，需要拉近并借「裂浪」普攻回血刷 Q 时。',
        whenNotToCast:
          '普通步卒扎堆且目标已在近战范围内时留住 E，等高威胁精英露面再锁。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [55, 65],
        cooldown: [15, 13],
        range: 380,
        width: 70,
        duration: [3, 3],
        damageType: 'physical',
        baseValues: [72, 122],
        adRatio: 0.56,
        upgradeNote: '2/9 级强化：提升掷刃伤害与减速效果，缩短冷却。',
      },
      R: {
        slot: 'R',
        id: 'tidebreaker_r',
        name: '沧海一断',
        targetType: 'direction',
        summary: '长直线宽幅潮刃横扫整条兵线，按已损血增伤并破盾（对首领/巨兽削盾 35% 上限 320/480，多目标衰减至 55%）；12 级斩杀返冷却。',
        detail:
          '挥出长 620 码、宽 165 码的潮刃巨斩横扫整条兵线，造成高额物理伤害并依据自身已损生命值比例最多额外增伤 30%（与「孤舟逆潮」加法叠加）；对常规及玄冥盾卫目标击碎护盾与减伤，对首领与夜幕巨兽按当前护盾 35% 削盾（上限 320/480）且不清除机制减伤；命中多个目标时沿波次方向依次衰减 12%（最低保留 55% 伤害）。12 级（2 阶）每斩杀 1 名敌人返还 6% 大招冷却（上限 30%）。',
        whenToCast:
          '玄冥盾卫带队排成纵列强推，且自身压到半血以下吃满逆潮增伤与破盾收益时。',
        whenNotToCast:
          '满血且面前只有三两只散兵时不要挥霍大招，留给盾兵纵队或首领波。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [95, 105],
        cooldown: [48, 40],
        range: 620,
        width: 165,
        damageType: 'physical',
        baseValues: [170, 270],
        adRatio: 0.8,
        upgradeNote: '6/12 级强化：大幅提升贯路伤害；12 级每斩杀敌人返还大招冷却（上限 30%）。',
      },
    },
    recommendedItems: [
      'strider_greaves',
      'crimson_cleaver',
      'ember_heart',
      'breaker_greatsword',
    ],
    buildPaths: [
      {
        id: 'tidebreaker_push',
        name: '狂潮破城',
        playstyleTag: '推线·斩杀',
        accentColor: '#FF9F43',
        summary: '疾步转线叠加高攻破盾，残血高吸血单人正面撕裂盾兵与攻城车。',
        items: [
          'strider_greaves',
          'crimson_cleaver',
          'ember_heart',
          'breaker_greatsword',
        ],
        synergyDoctrines: [
          'grove_hunter',
          'bounty_warrant',
          'woodland_ambush',
          'ult_aftershock',
        ],
      },
      {
        id: 'tidebreaker_fortress',
        name: '铁潮镇垣',
        playstyleTag: '守塔·反震',
        accentColor: '#60A5FA',
        summary: '传令提速防塔配双抗反甲，低血触发镇岳护盾安全吃满残血逆潮反打。',
        items: [
          'beacon_horn',
          'fortress_cuirass',
          'ember_heart',
          'bastion_aegis',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'fortify_craft',
          'beacon_resonance',
          'quartermaster_rebate',
        ],
      },
    ],
  },

  {
    id: 'nightswallow',
    name: '夜燕',
    title: '掠影暗羽',
    role: 'assassin',
    signatureColor: '#38BDF8',
    accentColor: '#A5F3FC',
    silhouette: 'wing',
    oneLineRole: '高机动切后斩首，击杀刷新位移',
    difficulty: 5,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      synergyReason: '铁壁扛线吸火、星火补足清兵，专心切入斩首精英。',
    },
    summary: '高机动单体斩杀刺客，专职切入拔除敌方幽烛祭司、自爆体与词缀精英，击杀刷新位移疾行脱身。',
    strengths: [
      '全队最高移速与可重置瞬步，多路游走救火响应极快',
      '羽幕沉默可直接打断治疗兵施法与自爆兵引爆',
      '大招锁定单体高额斩杀，处理高威胁精英与首领效率拔群',
    ],
    tradeoff: '身板脆弱且缺乏大规模清杂兵手段，技能落空或未触发击杀刷新时容易陷入被动。',
    baseStats: {
      maxHp: 550,
      maxMana: 320,
      hpRegen: 5.5,
      manaRegen: 6.0,
      attackDamage: 64,
      abilityPower: 20,
      armor: 22,
      magicResist: 22,
      attackSpeed: 0.9,
      attackRange: 78,
      moveSpeed: 208,
      radius: 17,
    },
    growthStats: {
      maxHp: 52,
      maxMana: 24,
      hpRegen: 0.45,
      manaRegen: 0.45,
      attackDamage: 4.0,
      abilityPower: 2.5,
      armor: 2.8,
      magicResist: 2.2,
      attackSpeed: 0.013,
    },
    passive: {
      id: 'nightswallow_passive',
      name: '衔羽破绽',
      summary: '脱战 4 秒或位移后下次普攻/单体技能附加「衔羽」魔伤爆发；击杀印记目标重置 F 冷却并回蓝。',
      detail:
        '脱战 4 秒或施放任意位移后，下一次普攻或单体技能为目标附加「衔羽」印记并造成额外无视 30% 魔抗的魔法爆发伤害。击杀带有「衔羽」印记的目标时，立即重置 F「掠影步」冷却并回复 35 点法力。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'nightswallow_q',
        name: '双燕穿云',
        targetType: 'point',
        summary: '射出两柄交错飞刃于目标点交汇，单刃物理伤害，双刃交汇对核心目标触发撕裂高伤与减速。',
        detail:
          '射出两柄弧线交错的飞刃于 360 码内目标点交汇：单刃造成物理伤害，处于半径 72 码交汇区的核心主目标触发双刃撕裂额外造成 65% 伤害并被减速 35% 持续 2 秒（交汇区其余副目标承受 100% 单刃保底伤害并同享减速）。',
        whenToCast:
          '把交汇落点精确压在后排幽烛祭司、蚀影弓手或精英身上触发双刃撕裂爆发。',
        whenNotToCast:
          '目标贴脸乱跑只能擦中单柄飞刃且需要留蓝打斩杀连招时。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [40, 45, 50],
        cooldown: [8.8, 7.8, 7.0],
        range: 360,
        radius: 72,
        width: 92,
        duration: [2.0, 2.0, 2.0],
        damageType: 'physical',
        baseValues: [58, 88, 124],
        adRatio: 0.56,
        upgradeNote: '1/4/9 级强化：提升单刃与双刃交汇撕裂伤害，缩短冷却。',
      },
      W: {
        slot: 'W',
        id: 'nightswallow_w',
        name: '掠影步',
        targetType: 'point',
        summary: '手动瞬步至 320 码内指定落点，落地短时提升移速与攻速，落点 90 码内背刺或带印记目标触发固定爆发。',
        detail:
          '严格瞬步至 320 码内玩家指向的精确落点（零磁吸劫持），落地后 2.5 秒内获得 +25% 移速与 +22% 攻速。若落点位于敌军背后或 90 码内存在带「衔羽」印记的目标，立即触发固定额外魔法爆发（零随机）。',
        whenToCast:
          '能瞬步到带「衔羽」印记的残血目标背后一击收割重置 F，或跨路救急时。',
        whenNotToCast:
          '往满血盾兵与步卒人堆里硬跳且无法触发击杀重置时，断档极易被集火秒杀。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [45, 45, 45],
        cooldown: [12, 10.5, 9],
        range: 320,
        radius: 90,
        duration: [2.5, 2.5, 2.5],
        damageType: 'magic',
        baseValues: [54, 86, 122],
        adRatio: 0.36,
        apRatio: 0.45,
        upgradeNote: '1/4/9 级强化：提高背刺/印记固定爆发伤害并缩短瞬步冷却。',
      },
      E: {
        slot: 'E',
        id: 'nightswallow_e',
        name: '暗羽幕',
        targetType: 'self',
        summary: '展开 1.5 秒星尘羽幕获高额闪避减伤与移速，并短暂沉默周围敌人（打断治疗、自爆与分裂精英裂解）。',
        detail:
          '展开持续 1.5 秒的星尘羽幕，获得 55% 闪避减伤与 +30% 移速，同时震击半径 180 码内敌人造成魔法伤害并沉默 1.6/2.2 秒，可直接打断治疗兵施法、自爆兵引爆与分裂精英阵亡裂解。',
        whenToCast:
          '分裂精英残血即将阵亡裂解、幽烛祭司正在读条抬血、黯火自爆体贴近防御塔即将引爆，或切入后排后需要减伤脱身时。',
        whenNotToCast:
          '赶路或面对无施法与自爆威胁的普通近战兵时不要随便交 E。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [55, 60],
        cooldown: [14, 12],
        range: 180,
        radius: 180,
        duration: [1.5, 1.5],
        damageType: 'magic',
        baseValues: [60, 105],
        apRatio: 0.5,
        upgradeNote: '2/9 级强化：提高羽幕魔伤与沉默时长至 2.2 秒，缩短冷却。',
      },
      R: {
        slot: 'R',
        id: 'nightswallow_r',
        name: '孤燕绝影',
        targetType: 'enemy_unit',
        summary: '鼠标准星锁定 380 码内单体，瞬步身后三段穿刺并按已损血斩杀（血条标示斩杀线）；击杀获脱身疾行。',
        detail:
          '以鼠标准星手动锁定 380 码内单体目标（非全圈自动瞄准，专切精英、首领与治疗兵），瞬步至目标身后发动三段瞬影穿刺，末段附加目标已损生命值 18%/24% 的物理斩杀伤害（对首领与夜幕巨兽额外斩杀上限 420/620）；完成击杀后获得 2.5 秒 +40% 移速脱身疾行。12 级（2 阶）附带 0.8 秒眩晕并将击杀溢出伤害以真实伤害溅射至 140 码内敌军。',
        whenToCast:
          '词缀精英、首领或关键治疗兵血量被压至 60% 以下，能吃满已损血斩杀并触发脱身疾行时。',
        whenNotToCast:
          '不要对满血玄冥盾卫或普通步卒交 R，会浪费整波唯一的定点斩杀牌。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [90, 100],
        cooldown: [44, 38],
        range: 380,
        radius: 140,
        duration: [2.5, 2.5],
        damageType: 'physical',
        baseValues: [215, 335],
        adRatio: 1.0,
        upgradeNote: '6/12 级强化：大幅提高三段斩杀伤害并缩短冷却，12 级附带短晕与溢出伤害溅射。',
      },
    },
    recommendedItems: [
      'strider_greaves',
      'night_stiletto',
      'ember_heart',
      'crimson_cleaver',
    ],
    buildPaths: [
      {
        id: 'nightswallow_sustain',
        name: '暗羽燃锋',
        playstyleTag: '游走·斩杀',
        accentColor: '#38BDF8',
        summary: '疾步跨路切入叠破甲与三件全能吸血，依托余烬灼烧与掠影刷新连续收割精英。',
        items: [
          'strider_greaves',
          'night_stiletto',
          'ember_heart',
          'crimson_cleaver',
        ],
        synergyDoctrines: [
          'woodland_ambush',
          'grove_hunter',
          'bounty_warrant',
        ],
      },
      {
        id: 'nightswallow_guard',
        name: '传令铁燕',
        playstyleTag: '守塔·反打',
        accentColor: '#60A5FA',
        summary: '传令光环加速防塔配反甲减攻速，半肉双冷却稳守塔前伺机暗羽反杀。',
        items: [
          'beacon_horn',
          'night_stiletto',
          'fortress_cuirass',
          'crimson_cleaver',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'beacon_resonance',
          'fortify_craft',
          'quartermaster_rebate',
        ],
      },
    ],
  },

  {
    id: 'starspark',
    name: '星火术士',
    title: '观星焚烬',
    role: 'mage',
    signatureColor: '#F5C443',
    accentColor: '#FEF08A',
    silhouette: 'star',
    oneLineRole: '聚怪星灼连锁，焦土陨星远程群清',
    difficulty: 3,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'lanternkeeper'],
      companionLanes: ['left', 'right'],
      synergyReason: '铁壁聚怪吃伤害、灯语保塔回蓝，放心交大清场。',
    },
    summary: '掌控星灼连锁与区域封锁的远程法师，擅长聚怪回蓝、焦土减速并以落点陨星清空密集夜潮。',
    strengths: [
      '3 层星灼殉爆连锁，面对密集人海与分裂词缀时清线效率冠绝全队',
      '聚星折跃兼具聚怪与回蓝，完美衔接星弧与陨星爆发',
      '陨星天坠兼具范围眩晕、满层灼烧与持续陨坑封路',
    ],
    tradeoff: '缺少位移保命手段且核心技能需预判延迟落点，被迅捷精英或夜蝠贴身时十分危险。',
    baseStats: {
      maxHp: 520,
      maxMana: 420,
      hpRegen: 4.8,
      manaRegen: 7.5,
      attackDamage: 48,
      abilityPower: 42,
      armor: 18,
      magicResist: 24,
      attackSpeed: 0.76,
      attackRange: 275,
      moveSpeed: 182,
      radius: 18,
    },
    growthStats: {
      maxHp: 48,
      maxMana: 38,
      hpRegen: 0.4,
      manaRegen: 0.65,
      attackDamage: 3.0,
      abilityPower: 6.5,
      armor: 2.4,
      magicResist: 2.0,
      attackSpeed: 0.018,
    },
    passive: {
      id: 'starspark_passive',
      name: '余烬星链',
      summary: '技能命中施加 3 秒「星灼」（上限 3 层）；3 层目标死亡时连锁引爆范围魔伤并传播 1 层星灼。',
      detail:
        '任意技能命中敌人时施加持续 3 秒的「星灼」持续魔法伤害（上限 3 层）。携带 3 层「星灼」的目标阵亡时触发星链引爆，对半径 140 码内敌军造成范围魔法伤害并传播 1 层「星灼」。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'starspark_q',
        name: '星弧爆裂',
        targetType: 'point',
        summary: '投掷压缩星核 0.25 秒后爆裂造成范围魔伤并叠 1 层星灼；命中已灼烧目标扩大爆炸半径。',
        detail:
          '向 380 码内目标点投掷压缩星核，0.25 秒后爆裂对半径 115 码内敌军造成魔法伤害并叠加 1 层「星灼」；若爆裂命中已处于「星灼」状态的敌人，爆炸半径扩大至 140 码。',
        whenToCast:
          '优先砸向已带「星灼」的密集敌群，利用扩大半径快速叠满 3 层触发连锁殉爆。',
        whenNotToCast:
          '敌兵高度分散、一发星核仅能擦中单只满血小兵且法力吃紧时。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [50, 58, 66],
        cooldown: [9.3, 8.6, 7.9],
        range: 380,
        radius: 115,
        damageType: 'magic',
        baseValues: [49, 74, 100],
        apRatio: 0.39,
        upgradeNote: '1/4/9 级强化：提高星核爆裂魔法伤害并缩短冷却。',
      },
      W: {
        slot: 'W',
        id: 'starspark_w',
        name: '炽焰星轨',
        targetType: 'direction',
        summary: '铺设 3 秒星火焦土带，持续造成魔法伤害并减速 15%。',
        detail:
          '沿指定方向铺设长 400 码、宽 120 码的星火焦土带持续 3 秒，对踏入的敌军持续造成魔法伤害、叠加「星灼」并施加 15% 减速。',
        whenToCast:
          '沿兵线必经隘口或防御塔前纵向铺设，持续减速整条纵队并同时铺开灼烧层数。',
        whenNotToCast:
          '横向斜铺导致敌兵 1 秒就走出焦土带，或兵线即将清空时不要乱铺。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [65, 72, 80],
        cooldown: [16, 15, 14],
        range: 400,
        width: 120,
        duration: [3, 3, 3],
        damageType: 'magic',
        baseValues: [55, 83, 116],
        apRatio: 0.37,
        upgradeNote: '1/4/9 级强化：提高焦土带总魔法伤害并缩短冷却。',
      },
      E: {
        slot: 'E',
        id: 'starspark_e',
        name: '聚星折跃',
        targetType: 'point',
        summary: '引力星涡将范围内敌军拉向中心并造成魔法伤害，每拉中一名回复法力（上限 5 名）。',
        detail:
          '在 360 码内目标点唤出半径 165 码的引力星涡，将范围内敌军牵引至中心并造成魔法伤害；每拉中 1 名敌人回复 10/15 点法力（上限 5 名）。',
        whenToCast:
          '能一次拉中 3~5 名敌军把散兵聚拢进焦土带或陨星落点，同时回蓝续航时。',
        whenNotToCast:
          '仅拉动 1 名敌人回蓝远不抵基础蓝耗时不要用 E 凑伤害。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [70, 75],
        cooldown: [16.5, 14.5],
        range: 360,
        radius: 165,
        damageType: 'magic',
        baseValues: [56, 88],
        apRatio: 0.34,
        upgradeNote: '2/9 级强化：提升星涡魔伤与单目标回蓝量（10→15），缩短冷却。',
      },
      R: {
        slot: 'R',
        id: 'starspark_r',
        name: '陨星天坠',
        targetType: 'point',
        summary: '0.85 秒预警后砸落巨型陨星，高额范围魔伤 + 0.75 秒眩晕 + 满层星灼并留 2 秒陨坑；12 级散落 3 颗小星陨。',
        detail:
          '在 460 码内目标点生成 0.85 秒星图预警后砸落巨型陨星，对半径 210 码内敌军造成高额范围魔法伤害与 0.75 秒眩晕，直接挂满 3 层「星灼」并留下持续 2 秒的灼烧陨坑。12 级（2 阶）额外向四周散落 3 颗小星陨造成二次轰炸。',
        whenToCast:
          '预判整波兵潮行进前方半个身位，或配合己方减速与定身控住高价值精英与首领时。',
        whenNotToCast:
          '敌方迅捷精英无减速正在高速冲刺，0.85 秒延迟极易砸空时不要强放。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [110, 125],
        cooldown: [56, 53],
        range: 460,
        radius: 210,
        duration: [2.0, 2.0],
        damageType: 'magic',
        baseValues: [180, 270],
        apRatio: 0.66,
        upgradeNote: '6/12 级强化：大幅提升陨星爆发并缩短冷却，12 级额外散落 3 颗小星陨。',
      },
    },
    recommendedItems: [
      'starstep_boots',
      'chronicle_codex',
      'void_prism',
      'astral_scepter',
    ],
    buildPaths: [
      {
        id: 'starspark_burst',
        name: '焚星爆发',
        playstyleTag: '清潮·法核',
        accentColor: '#F5C443',
        summary: '踏星回蓝配星图权杖极致堆叠法强与法穿，星灼连爆瞬间蒸发整波兵潮。',
        items: [
          'starstep_boots',
          'chronicle_codex',
          'void_prism',
          'astral_scepter',
        ],
        synergyDoctrines: [
          'bounty_warrant',
          'grove_hunter',
          'ult_aftershock',
          'woodland_ambush',
        ],
      },
      {
        id: 'starspark_bastion',
        name: '传令铁阵',
        playstyleTag: '守塔·法坦',
        accentColor: '#60A5FA',
        summary: '传令号配烽垣重铠大幅提升血甲与防塔攻速，稳站塔前持续法穿控场。',
        items: [
          'beacon_horn',
          'chronicle_codex',
          'fortress_cuirass',
          'void_prism',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'beacon_resonance',
          'fortify_craft',
          'quartermaster_rebate',
        ],
      },
    ],
  },

  {
    id: 'windplume',
    name: '风翎',
    title: '长风猎羽',
    role: 'marksman',
    signatureColor: '#4ADE80',
    accentColor: '#BBF7D0',
    silhouette: 'bow',
    oneLineRole: '走位叠风速射，穿透清兵稳杀首领',
    difficulty: 3,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'starspark'],
      companionLanes: ['left', 'right'],
      synergyReason: '铁壁抗压定身、星火群清补控，五维完备最稳开荒。',
    },
    summary: '依靠走位叠加风势的远程持续输出射手，兼具对飞行兵与攻城车的特化破甲及全路穿透狙杀能力。',
    strengths: [
      '全队最远基础射程与走 A 刷新风势机制，持续单体与穿线输出极强',
      '猎风印羽附带百分比最大生命伤害与对空/对攻城车额外穿甲，专克重甲与飞行潮',
      '大招可超远全路支援，跨距离清理飞行兵并铺设顺风加速带',
    ],
    tradeoff: '基础生命与双抗偏低，输出极度依赖持续走位拉扯与回风踏步的精准脱身。',
    baseStats: {
      maxHp: 570,
      maxMana: 310,
      hpRegen: 5.6,
      manaRegen: 5.8,
      attackDamage: 58,
      abilityPower: 0,
      armor: 22,
      magicResist: 22,
      attackSpeed: 0.97,
      attackRange: 315,
      moveSpeed: 188,
      radius: 17,
    },
    growthStats: {
      maxHp: 53,
      maxMana: 25,
      hpRegen: 0.46,
      manaRegen: 0.42,
      attackDamage: 4.5,
      abilityPower: 0,
      armor: 2.6,
      magicResist: 1.8,
      attackSpeed: 0.017,
    },
    passive: {
      id: 'windplume_passive',
      name: '顺风连弦',
      summary: '命中叠「风势」（上限 6 层，每层 +3.5% 攻速 +3% 移速）；移动后普攻刷新层数且每第 4 箭射出穿透「贯风箭」。',
      detail:
        '普攻或技能命中叠加 1 层「风势」（上限 6 层，每层 +3.5% 攻速与 +3% 移速，持续 4 秒）。移动后衔接普攻可刷新全部层数时长，且每第 4 支普攻化为直线穿透的「贯风箭」造成额外物理伤害。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'windplume_q',
        name: '疾羽齐射',
        targetType: 'direction',
        summary: '扇形齐射 5 支穿透风羽箭（每箭最多贯穿 3 敌）并轻微减速；多箭命中同一目标后续造成 35% 伤害。',
        detail:
          '向指定方向扇形齐射 5 支风羽箭，每箭最多穿透 3 名敌人（每次穿透衰减至 80%）造成物理伤害并施加 20% 减速持续 1.5 秒。多支箭矢命中同一目标时，第 2 支起的后续箭矢造成 35% 伤害，兼顾穿透清线与近身爆发首领。',
        whenToCast:
          '远距离扇形穿透整排兵潮压低血线，或面对大体型首领与攻城车在安全中近距离吃满多箭爆发时。',
        whenNotToCast:
          '仅剩单只普通小兵且可用普攻刷新「顺风连弦」免费收掉时，不必耗蓝交 Q。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [45, 50, 55],
        cooldown: [6.5, 5.5, 4.5],
        range: 430,
        width: 190,
        duration: [1.5, 1.5, 1.5],
        damageType: 'physical',
        baseValues: [76, 118, 165],
        adRatio: 0.62,
        upgradeNote: '1/4/9 级强化：提高单箭基础物理伤害并缩短齐射冷却。',
      },
      W: {
        slot: 'W',
        id: 'windplume_w',
        name: '回风踏步',
        targetType: 'direction',
        summary: '轻盈滑步拉开距离，起点留下 2.5 秒气旋击退并减速近身敌人，自身 2 秒射程小幅提升。',
        detail:
          '沿指定方向轻盈滑步 240 码拉开身位，在起点留下持续 2.5 秒、半径 125 码的回风气旋击退近身敌人并造成伤害与 35% 减速，同时自身 2 秒内攻击射程提升 45 码。',
        whenToCast:
          '黯火自爆体、迅捷精英或夜蝠突脸贴身时反手滑步，用起点气旋击退减速并借射程加成反打。',
        whenNotToCast:
          '安全输出期不要拿 F 当纯伤害技能前跳贴脸，交掉唯一位移后极易被自爆兵秒杀。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [50, 50, 50],
        cooldown: [11, 9.5, 8],
        range: 240,
        radius: 125,
        duration: [2.5, 2.5, 2.5],
        damageType: 'physical',
        baseValues: [58, 92, 130],
        adRatio: 0.4,
        upgradeNote: '1/4/9 级强化：提高起点气旋伤害并缩短滑步保命冷却。',
      },
      E: {
        slot: 'E',
        id: 'windplume_e',
        name: '猎风印羽',
        targetType: 'self',
        summary: '6 秒内普攻附带目标最大生命值百分比额外物理伤害（单次上限 60/85），对飞行兵和攻城车获额外护甲穿透。',
        detail:
          '张弓凝聚猎风印羽，6 秒内每次普攻额外附带目标 3.0%/4.5% 最大生命值的物理伤害（单次上限 60/85，对高血精英与首领统一生效），并针对夜蝠掠空者与破垣攻城车额外获得 +18/+28 固定护甲穿透。',
        whenToCast:
          '破垣攻城车、夜蝠掠空者、坚韧精英或首领进入射程，准备持续走 A 打满 6 秒破甲百分比输出时。',
        whenNotToCast:
          '面前只有脆皮步卒或正准备跨路赶路无法持续普攻时不要提前开 E。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [55, 65],
        cooldown: [17, 15],
        range: 315,
        duration: [6, 6],
        damageType: 'physical',
        // 目标最大生命值百分比比例（3.0% / 4.5%）
        baseValues: [0.03, 0.045],
        upgradeNote: '2/9 级强化：提高百分比最大生命伤害（3.0%→4.5%，上限 60→85）与对空/攻城车护甲穿透。',
      },
      R: {
        slot: 'R',
        id: 'windplume_r',
        name: '长风贯岳',
        targetType: 'direction',
        summary: '超远全路穿透巨箭贯穿兵线造成高额物理伤害，对飞行兵与远距离目标 +20% 伤害；12 级留 4 秒顺风带。',
        detail:
          '射出射程 860 码、宽 140 码的穿透巨箭贯穿整条兵线造成高额物理伤害；对飞行兵及 450 码外远距离目标额外造成 +20% 伤害。12 级（2 阶）箭矢沿途留下持续 4 秒的顺风加速带，令友军获得 +25% 移速。',
        whenToCast:
          '敌军沿兵线排成纵列、大批夜蝠掠空者压境，或 450 码外远程支援另一路狙杀残血首领时。',
        whenNotToCast:
          '近身贴脸只为打 1~2 只残血杂兵时不要交 R（吃不到远距 +20% 加成且白白交掉大招冷却）。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [100, 110],
        cooldown: [40, 34],
        range: 860,
        width: 140,
        damageType: 'physical',
        baseValues: [225, 355],
        adRatio: 0.95,
        upgradeNote: '6/12 级强化：大幅提升全路穿透巨箭伤害并缩短冷却；12 级沿途留下 4 秒友军加速顺风带。',
      },
    },
    recommendedItems: [
      'strider_greaves',
      'gale_recurve',
      'breaker_greatsword',
      'night_stiletto',
    ],
    buildPaths: [
      {
        id: 'windplume_siege',
        name: '连矢破城',
        playstyleTag: '推线·破甲',
        accentColor: '#4ADE80',
        summary: '疾步高攻速配重剑与暗刃穿甲，专精速拆盾兵、攻城车与首领高额点杀。',
        items: [
          'strider_greaves',
          'gale_recurve',
          'breaker_greatsword',
          'night_stiletto',
        ],
        synergyDoctrines: [
          'grove_hunter',
          'bounty_warrant',
          'rapid_turrets',
          'fortify_craft',
        ],
      },
      {
        id: 'windplume_sustain',
        name: '踏星饮血',
        playstyleTag: '续航·连招',
        accentColor: '#38BDF8',
        summary: '踏星回蓝叠 25% 冷却高频放箭，配赤潮饮血双吸血拉扯反打显著降阵亡。',
        items: [
          'starstep_boots',
          'gale_recurve',
          'crimson_cleaver',
          'night_stiletto',
        ],
        synergyDoctrines: [
          'companion_protocol',
          'ult_aftershock',
          'woodland_ambush',
          'beacon_resonance',
        ],
      },
    ],
  },

  {
    id: 'lanternkeeper',
    name: '灯语者',
    title: '烽垣守火',
    role: 'support',
    signatureColor: '#FFF3B0',
    accentColor: '#FDBA74',
    silhouette: 'lantern',
    oneLineRole: '回血护塔加速，全图群体无敌保底',
    difficulty: 2,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
      synergyReason: '铁壁前排稳住兵线、风翎安心输出，全图保塔无短板。',
    },
    summary: '兼具保塔、治疗、加速与团队无敌的守望辅助，擅长在高压波次稳住防御塔血线并逆转首领爆发。',
    strengths: [
      '烽垣星盾可二选一保护英雄或大幅强化防御塔护盾与攻速，战略价值独特',
      '不灭长明提供全图友方英雄驱散与无敌，是硬吃首领终结技的王牌底牌',
      '引路风灯大幅加速跨路转线并间歇打断冲锋',
    ],
    tradeoff: '个人清线与单体击杀伤害偏低，独守高压一路时依赖防御塔火力配合。',
    baseStats: {
      maxHp: 530,
      maxMana: 400,
      hpRegen: 5.6,
      manaRegen: 8.0,
      attackDamage: 50,
      abilityPower: 34,
      armor: 20,
      magicResist: 24,
      attackSpeed: 0.82,
      attackRange: 255,
      moveSpeed: 186,
      radius: 18,
    },
    growthStats: {
      maxHp: 48,
      maxMana: 36,
      hpRegen: 0.48,
      manaRegen: 0.68,
      attackDamage: 3.2,
      abilityPower: 5.2,
      armor: 2.3,
      magicResist: 2.0,
      attackSpeed: 0.02,
    },
    passive: {
      id: 'lanternkeeper_passive',
      name: '守望余辉',
      summary: '施加治疗或护盾时双方获 3 秒「余辉」（回蓝 + 移速），下次普攻附光尘魔伤并令友方英雄对该目标增伤 8%。',
      detail:
        '每当施加治疗或护盾时，自身与受助目标获得 3 秒「余辉」（提升法力回复与 +15% 移速）；灯语者下一次普攻附带光尘魔法伤害并标记敌人 4 秒，令友方英雄对该目标造成的伤害提高 8%。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'lanternkeeper_q',
        name: '明灯甘露',
        targetType: 'point',
        summary: '抛出明灯照亮区域，治疗范围内友军英雄与小兵（低血目标 +30%）并伤害减速敌军。',
        detail:
          '向 380 码内目标点抛出明灯照亮半径 195 码区域，治疗范围内友方英雄与我方小兵（生命值低于 40% 的目标治疗量 +30%），同时对范围内敌军造成等额 72% 的魔法伤害并减速 25% 持续 2 秒。',
        whenToCast:
          '我方英雄或兵线血量低于 40% 且与敌兵交火扎堆时，同时吃满 +30% 低血治疗与减速伤敌。',
        whenNotToCast:
          '友军满血且只是想远程消耗几只满血小兵时不要频繁交 Q 耗空法力。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [55, 62, 70],
        cooldown: [9.5, 8.8, 8.2],
        range: 380,
        radius: 195,
        duration: [2.0, 2.0, 2.0],
        damageType: 'magic',
        baseValues: [64, 96, 132],
        apRatio: 0.65,
        upgradeNote: '1/4/9 级强化：同步提升区域治疗与照耀魔伤，缩短冷却。',
      },
      W: {
        slot: 'W',
        id: 'lanternkeeper_w',
        name: '烽垣星盾',
        targetType: 'ally_or_tower',
        summary: '为友军英雄或我方防御塔施加 4 秒琥珀护盾；给塔护盾 +18% 且攻速 +20%，给英雄 +25% 移速。',
        detail:
          '为 400 码内一名友军英雄或我方防御塔施加持续 4 秒的琥珀护盾。若施放给防御塔，护盾值额外提高 18% 且防御塔攻速提升 20%；若施放给友军英雄，额外赋予 +25% 移速。',
        whenToCast:
          '防御塔遭攻城车与首领集火（吃满护盾 +18% 与塔攻速 +20%），或掩护残血主控英雄加速转线时。',
        whenNotToCast:
          '波次尾声无集火威胁时不要随手乱套，确保塔或队友被集火瞬间手里有盾。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [60, 68, 76],
        cooldown: [14, 13, 12.2],
        range: 400,
        duration: [4.0, 4.0, 4.0],
        baseValues: [98, 146, 195],
        apRatio: 0.44,
        upgradeNote: '1/4/9 级强化：提高基础护盾值并缩短冷却时间。',
      },
      E: {
        slot: 'E',
        id: 'lanternkeeper_e',
        name: '引路风灯',
        targetType: 'direction',
        summary: '铺设 4 秒星灯通道，友军 +30% 移速与 +15% 攻速，敌军减速 30% 并间歇灼光打断冲锋。',
        detail:
          '沿指定方向铺设长 440 码、宽 140 码的星灯通道持续 4 秒：通道内友军获得 +30% 移速与 +15% 攻速，敌军被减速 30% 并每秒承受灼光魔法伤害且打断高速敌兵冲锋（首领/夜幕巨兽豁免定身）。',
        whenToCast:
          '跨路支援、帮风翎与星火拉开风筝通道，或敌方高速兵冲塔需要沿路减速打断时。',
        whenNotToCast:
          '无人需要转线或拉扯、敌我已原地站桩贴身混战尾声时留作下一轮转线加速。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [65, 75],
        cooldown: [14, 12],
        range: 440,
        width: 140,
        duration: [4.0, 4.0],
        damageType: 'magic',
        baseValues: [75, 130],
        apRatio: 0.45,
        upgradeNote: '2/9 级强化：提升通道灼光伤害并缩短冷却时间。',
      },
      R: {
        slot: 'R',
        id: 'lanternkeeper_r',
        name: '不灭长明',
        targetType: 'self',
        summary: '全体友方英雄获 2.0/2.4 秒无敌并立刻驱散控制，结束时按抵挡伤害比例回血；12 级附近防御塔同步获护盾减伤。',
        detail:
          '点亮长明主灯，使全图所有友方英雄立刻驱散控制并获得 2.0/2.4 秒无敌；无敌结束时依据基础值外加期间抵挡伤害的 32% 回复生命。12 级（2 阶）同步为 420 码内我方防御塔施加 5 秒高额护盾与 3 秒 25% 减伤。',
        whenToCast:
          '首领终结技预警落地前、多只黯火自爆体贴脸或残血断潮客反打的 2 秒生死窗口按下。',
        whenNotToCast:
          '仅承受常规小兵消耗或无敌结束后无反打与撤退空间时不要提前交掉最长冷却王牌。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [110, 125],
        cooldown: [56, 54],
        range: 0,
        radius: 420,
        duration: [2.0, 2.4],
        baseValues: [120, 165],
        apRatio: 0.55,
        upgradeNote: '6/12 级强化：延长全队无敌至 2.4 秒并提高结束回血，12 级附近防御塔同步获得高额护盾与短暂减伤。',
      },
    },
    recommendedItems: [
      'beacon_horn',
      'chronicle_codex',
      'void_prism',
      'beacon_censer',
    ],
    buildPaths: [
      {
        id: 'lanternkeeper_ward',
        name: '明灯护垣',
        playstyleTag: '护盾·保塔',
        accentColor: '#FDBA74',
        summary: '传令配祝祷炉叠满 40% 冷却，最大化明灯回血、防塔护盾与友军攻速光环。',
        items: [
          'beacon_horn',
          'chronicle_codex',
          'void_prism',
          'beacon_censer',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'fortify_craft',
          'beacon_resonance',
          'companion_protocol',
        ],
      },
      {
        id: 'lanternkeeper_flare',
        name: '踏星炽灯',
        playstyleTag: '压线·法伤',
        accentColor: '#A78BFA',
        summary: '踏星游走转线配星图权杖高法强，以高额明灯法伤与破魔抗直接压制兵线。',
        items: [
          'starstep_boots',
          'chronicle_codex',
          'void_prism',
          'astral_scepter',
        ],
        synergyDoctrines: [
          'bounty_warrant',
          'quartermaster_rebate',
          'woodland_ambush',
          'ult_aftershock',
        ],
      },
    ],
  },

  {
    id: 'duskbell',
    name: '暮钟',
    title: '守垣青铎',
    role: 'tank',
    signatureColor: '#2DD4BF',
    accentColor: '#99F6E4',
    silhouette: 'bell',
    oneLineRole: '镇钟震退反制，落阵减伤稳守塔线',
    difficulty: 2,
    recommendedPairing: {
      companionHeroIds: ['windplume', 'starspark'],
      companionLanes: ['left', 'right'],
      synergyReason: '阵前震退护塔稳防线，风翎点杀、星火群清夜潮。',
    },
    summary:
      '稳守塔线的阵地反制型青铜钟坦，擅长震退突脸兵潮、远程定音沉默打断施法，并以巨钟结界替友军减伤稳线。',
    strengths: [
      '中近程敲钟震退与远程点落沉默，无需贴身拼命即可稳断自爆兵、祭司与蚀塔使',
      '青钟护垣同时覆盖自身、附近友军英雄与防御塔，残血守塔容错极高',
      '巨钟镇岳兼具群晕、强减速与 18% 友军减伤结界，团战保护后排极稳',
    ],
    tradeoff: '缺少突进位移与高额单体爆发，面对超远分散敌军需配合射手或法师收割。',
    baseStats: {
      maxHp: 680,
      maxMana: 330,
      hpRegen: 6.4,
      manaRegen: 6.2,
      attackDamage: 52,
      abilityPower: 28,
      armor: 29,
      magicResist: 26,
      attackSpeed: 0.76,
      attackRange: 120,
      moveSpeed: 182,
      radius: 21,
    },
    growthStats: {
      maxHp: 58,
      maxMana: 26,
      hpRegen: 0.52,
      manaRegen: 0.45,
      attackDamage: 3.6,
      abilityPower: 3.8,
      armor: 2.7,
      magicResist: 1.8,
      attackSpeed: 0.018,
    },
    passive: {
      id: 'duskbell_passive',
      name: '余韵镇魂',
      summary:
        '施放技能或每受 6 次敌方伤害叠 1 层「钟韵」（上限 3 层，每层 +2% 减伤）；下次普攻清层震出魔伤钟波并刷新 3.5 秒护盾与 5% 减伤，满层附减速。',
      detail:
        '每次施放 Q / F / E / R 或每承受 6 次敌方伤害（含 0.25 秒受击计次间隔）积蓄 1 层「钟韵」（上限 3 层，持续 7 秒），每持有 1 层提供 2% 伤害减免（满 3 层 6%）。下一次普攻消耗全部层数，在 175 码范围震出青铜钟波造成魔法伤害并刷新自身持续 3.5 秒的护盾与 5%「余韵护体」减伤（层数越高伤害与护盾越厚）；消耗满 3 层时额外对命中敌军施加 25% 减速持续 1.5 秒。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'duskbell_q',
        name: '鸣铎震波',
        targetType: 'direction',
        summary:
          '向前方扇形敲出青铜音波造成魔法伤害、减速并小幅击退近身敌人；命中攻城车或精英额外削弱魔抗。',
        detail:
          '向前方 300 码（近宽 100 码、远宽 190 码）的扇形敲出青铜音波，造成魔法伤害与 25% 减速持续 2 秒，并将近身敌军向外小幅击退 45 码；命中攻城车、精英、首领或夜幕巨兽时额外削弱其 15% 魔抗持续 4 秒。',
        whenToCast:
          '自爆兵、近战兵贴近防御塔或自身需要击退拉距离，或先手为法师队友挂上 15% 削魔抗时。',
        whenNotToCast:
          '敌军正处在我方星火大招落点中心时，不要反向乱敲把敌群震出技能范围。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [45, 50, 55],
        cooldown: [9.0, 8.0, 7.0],
        range: 300,
        width: 190,
        duration: [2.0, 2.0, 2.0],
        damageType: 'magic',
        baseValues: [50, 76, 104],
        apRatio: 0.3,
        hpRatio: 0.025,
        upgradeNote: '1/4/9 级强化：提高扇形音波魔法伤害并缩短敲钟冷却。',
      },
      W: {
        slot: 'W',
        id: 'duskbell_w',
        name: '青钟护垣',
        targetType: 'self',
        summary:
          '获 3.5 秒护盾与 15% 减伤，并为 260 码内友军英雄套 50% 护盾、为最近防御塔套 25% 护盾并减速周身敌军。',
        detail:
          '原地敲响护垣青钟，自身获得基础值外加 5.5% 最大生命值的护盾与 3.5 秒 15% 伤害减免；同时为 260 码内友方英雄施加 50% 等额护盾、为最近一座防御塔施加 25% 等额护盾，并对 220 码内敌军施加 20% 减速持续 2 秒。',
        whenToCast:
          '防御塔或身旁脆皮队友即将吃下首领技能、自爆兵爆发或整波集火时。',
        whenNotToCast:
          '波次空档或周围既无队友也无攻塔压力时保留冷却，避免高压波次手里无盾。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [55, 62, 70],
        cooldown: [15, 13.5, 12],
        range: 260,
        radius: 260,
        duration: [3.5, 3.5, 3.5],
        baseValues: [75, 112, 152],
        hpRatio: 0.055,
        upgradeNote: '1/4/9 级强化：提高基础护盾厚度并缩短护垣冷却时间。',
      },
      E: {
        slot: 'E',
        id: 'duskbell_e',
        name: '定音镇魂',
        targetType: 'point',
        summary:
          '在目标点落下镇魂钟印造成范围魔法伤害、沉默 1.4/2.0 秒并向钟心轻拉，专断祭司、自爆与蚀塔咏唱。',
        detail:
          '在 360 码内目标点即时敲落半径 150 码的镇魂钟印，造成魔法伤害、施加 1.4/2.0 秒沉默并将范围内敌军向钟心轻拉 45 码，可远程安全打断幽烛祭司、自爆体、分裂精英裂解及蚀塔使/唤潮者咏唱。',
        whenToCast:
          '敌方蚀塔使或唤潮者刚亮红线读条、自爆兵逼近防御塔，或后排祭司扎堆抬血需要远程沉默打断时。',
        whenNotToCast:
          '普通步卒散兵期不要随意用 E 补刀，确保关键咏唱怪露面时手里捏着远程沉默。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [60, 68],
        cooldown: [15.5, 13.5],
        range: 360,
        radius: 150,
        duration: [1.4, 2.0],
        damageType: 'magic',
        baseValues: [48, 78],
        apRatio: 0.3,
        hpRatio: 0.018,
        upgradeNote: '2/9 级强化：提高钟印魔伤并将沉默时长延长至 2.0 秒，缩短冷却。',
      },
      R: {
        slot: 'R',
        id: 'duskbell_r',
        name: '巨钟镇岳',
        targetType: 'point',
        summary:
          '在目标区召落青铜巨钟眩晕 1.0/1.4 秒，留下 4 秒「镇垣结界」减速敌军并为圈内友军提供 18% 减伤；12 级结束再震护盾波。',
        detail:
          '在 380 码内目标点召落半径 230 码的青铜巨钟，落钟瞬间造成范围魔法伤害并眩晕敌军 1.0/1.4 秒，随后留下持续 4 秒的「镇垣结界」：每 0.5 秒脉动轻度魔法伤害、减速圈内敌军 25% 并为圈内友方英雄持续提供 18% 伤害减免。12 级（2 阶）结界结束时再震出 35% 落钟伤害并为圈内友军刷新 3 秒护盾。',
        whenToCast:
          '整波精英与首领压到塔前准备接团，落钟同时控住敌群并把友军罩进 18% 减伤结界时。',
        whenNotToCast:
          '波次只剩零星残血小兵或距离主力交战区过远、友军吃不到减伤结界时不要急交大招。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [100, 110],
        cooldown: [52, 44],
        range: 380,
        radius: 230,
        duration: [4.0, 4.0],
        damageType: 'magic',
        baseValues: [125, 190],
        apRatio: 0.38,
        hpRatio: 0.042,
        upgradeNote: '6/12 级强化：延长眩晕至 1.4 秒并提高落钟爆发；12 级结界结束再震伤害并刷新友军护盾。',
      },
    },
    recommendedItems: [
      'steadfast_treads',
      'fortress_cuirass',
      'warden_mantle',
      'bastion_aegis',
    ],
    buildPaths: [
      {
        id: 'duskbell_bulwark',
        name: '青铎镇垣',
        playstyleTag: '重甲·守塔',
        accentColor: '#2DD4BF',
        summary: '坚步反甲双抗配镇岳护盾，稳站阵前硬扛集火并持续震退沉默打断咏唱。',
        items: [
          'steadfast_treads',
          'fortress_cuirass',
          'warden_mantle',
          'bastion_aegis',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'fortify_craft',
          'beacon_resonance',
          'quartermaster_rebate',
        ],
      },
      {
        id: 'duskbell_resonance',
        name: '踏星钟韵',
        playstyleTag: '推线·法坦',
        accentColor: '#A78BFA',
        summary: '踏星回蓝叠冷却配星图权杖高法强，强化鸣铎与巨钟魔伤音波清兵推线。',
        items: [
          'starstep_boots',
          'warden_mantle',
          'fortress_cuirass',
          'astral_scepter',
        ],
        synergyDoctrines: [
          'bounty_warrant',
          'woodland_ambush',
          'ult_aftershock',
          'companion_protocol',
        ],
      },
    ],
  },
  {
    id: 'wayweaver',
    name: '织路师',
    title: '经纬司阵',
    role: 'mage',
    signatureColor: '#A3E635',
    accentColor: '#ECFCCB',
    silhouette: 'compass',
    oneLineRole: '阵法控场，跨路布阵定身并提速兵线防塔',
    difficulty: 3,
    recommendedPairing: {
      companionHeroIds: ['ironwall', 'windplume'],
      companionLanes: ['left', 'right'],
      synergyReason:
        '铁壁左翼聚怪稳线，风翎右翼借织路师双抗削弱与攻速阵极速收割空袭和首领，织路师中路控场并用超远大招跨路驰援两翼。',
    },
    summary:
      '擅长阵地禁锢、聚束破防与跨路兵线/防塔提速的战术控场法控，借巡路星旗与 920 码天枢星阵掌控三路与星坛节奏。',
    strengths: [
      'Q 延迟群体禁锢触发兵线反哺，配合 E 廊道法线聚束把散敌与飞蝠拢进火力圈',
      'F 巡路策旗 5 秒持续加速我方小兵、友军与防塔，并削弱飞蝠、攻城车与盾兵护甲',
      'R 天枢驰援阵拥有 920 码超远跨路射程，一招兼顾远距定身、削双抗与全友军防塔提速',
    ],
    tradeoff:
      '无直接回血与护盾手段，自身身板偏中等，需依托阵法禁锢、聚束减速与加速拉扯保持中程站位，避免被高爆发敌群贴脸秒杀。',
    baseStats: {
      maxHp: 545,
      maxMana: 330,
      hpRegen: 3.4,
      manaRegen: 3.4,
      attackDamage: 51,
      abilityPower: 36,
      armor: 21,
      magicResist: 25,
      attackSpeed: 0.78,
      attackRange: 265,
      moveSpeed: 188,
      radius: 17,
    },
    growthStats: {
      maxHp: 52,
      maxMana: 32,
      hpRegen: 0.36,
      manaRegen: 0.38,
      attackDamage: 3.2,
      abilityPower: 5.6,
      armor: 2.4,
      magicResist: 2.1,
      attackSpeed: 0.016,
    },
    passive: {
      id: 'wayweaver_passive',
      name: '经纬余脉',
      summary:
        '施放技能或每 4 次普攻触发「织星梭」（+35 射程、额外魔伤与 120 码 20% 减速）；命中已受控或减速目标额外削弱 10% 双抗并回 12 蓝。',
      detail:
        '每次施放 Q / F / E / R（持续 7 秒）或每第 4 次普攻，下一次普攻化为「织星梭」：攻击距离提升 35 码并附带 22 + 4×等级 + 25% 法强的额外魔法伤害，同时使目标及周围 120 码敌军减速 20% 持续 2 秒。若主目标受击前已处于禁锢、眩晕、减速、沉默或嘲讽状态，本次织星梭额外削弱其 10% 护甲与 10% 魔抗（下限 6，持续 3.5 秒）并回复自身 12 点法力。',
    },
    skills: {
      Q: {
        slot: 'Q',
        id: 'wayweaver_q',
        name: '经纬缚阵',
        targetType: 'point',
        summary:
          '向目标点抛下 0.35 秒蓄纹符印，引爆造成范围魔伤并禁锢；命中至少 2 名敌军时反哺 180 码内友军与小兵攻速移速。',
        detail:
          '在 400 码内目标点落下半径 135 码的星纬符印，0.35 秒后收束引爆造成魔法伤害并禁锢敌军 1.1/1.35/1.6 秒。若本次成功命中（禁锢或击倒）至少 2 名敌军，符印立即鼓舞 180 码内友方英雄与我方小兵，获得 +18% 攻速与 +15% 移速持续 3 秒。',
        whenToCast:
          '敌兵与我方小兵交汇或刚被 E 聚束成团时落印，同时吃满群体禁锢与友兵攻速提速。',
        whenNotToCast:
          '单只散兵边缘游走且无法触发 2 敌反哺时不必频繁空交，留蓝等兵潮合拢。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [50, 56, 62],
        cooldown: [9.5, 8.5, 7.5],
        range: 400,
        radius: 135,
        duration: [1.1, 1.35, 1.6],
        damageType: 'magic',
        baseValues: [62, 95, 132],
        apRatio: 0.75,
        upgradeNote: '1/4/9 级强化：提高缚阵魔伤、延长禁锢时长并缩短冷却。',
      },
      W: {
        slot: 'W',
        id: 'wayweaver_w',
        name: '巡路策旗',
        targetType: 'point',
        summary:
          '插下 5 秒巡路星旗：提升圈内友军/小兵攻速移速及防塔 +15% 攻速，持续阵伤减速敌军并削弱盾兵/攻城车/飞蝠护甲。',
        detail:
          '在 420 码内目标点插下一面持续 5 秒、半径 185 码的巡路星旗（同场限 1 面，重放迁旗）：持续赋予圈内我方小兵与友方英雄 +20%/24%/28% 攻速与 +18% 移速、赋予圈内我方防御塔 +15% 攻速；同时每秒（共 5 跳）对圈内敌军造成持续魔法伤害与 20% 减速，并对盾兵、攻城车与飞蝠额外施加 12% 破甲（下限 8）持续 2 秒。',
        whenToCast:
          '我方兵线压塔前推、防御塔迎击飞蝠/攻城车，或双翼星坛争夺需要长时攻速阵地时。',
        whenNotToCast:
          '波次交火即将结束且敌群已离开旗圈位置时保留冷却，避免把 5 秒星旗插在空路。',
        unlockLevel: 1,
        maxRank: 3,
        manaCost: [55, 62, 70],
        cooldown: [13.5, 12.2, 11.0],
        range: 420,
        radius: 185,
        duration: [5.0, 5.0, 5.0],
        damageType: 'magic',
        baseValues: [100, 150, 210],
        apRatio: 0.7,
        upgradeNote: '1/4/9 级强化：提高 5 秒总阵伤与友军攻速加成，并缩短冷却。',
      },
      E: {
        slot: 'E',
        id: 'wayweaver_e',
        name: '折纬牵引',
        targetType: 'direction',
        summary:
          '铺开 460×130 星轨减速敌军，将非首领/非巨兽敌人向中轴聚束牵引 65 码并赋予自身 2.5 秒 +28% 移速。',
        detail:
          '沿指定方向展开长 460 码、宽 130 码的折纬星轨，对廊道内敌军造成魔法伤害与 30% 减速持续 2.5 秒，并将非首领/非巨兽敌军沿法线向廊道中轴聚束牵引最多 65 码（将散敌与飞蝠精准拢进 Q 缚阵与防塔/队友火力圈）；同时织路师自身获得 +28% 移速持续 2.5 秒便于拉扯或跨路转线。',
        whenToCast:
          '先手 E 把散兵或飞蝠聚束到一条直线上紧接 Q 禁锢集火，或在危机时借 2.5 秒加速拉开安全距离与快速转线。',
        whenNotToCast:
          '仅用来补刀单个残血小兵时不要随意交掉唯一的自保加速与聚束控场。',
        unlockLevel: 2,
        maxRank: 2,
        manaCost: [58, 66],
        cooldown: [14.5, 12.5],
        range: 460,
        width: 130,
        duration: [2.5, 2.5],
        damageType: 'magic',
        baseValues: [68, 112],
        apRatio: 0.48,
        upgradeNote: '2/9 级强化：提高星轨魔伤并缩短聚束冷却。',
      },
      R: {
        slot: 'R',
        id: 'wayweaver_r',
        name: '天枢驰援阵',
        targetType: 'point',
        summary:
          '超远 920 码跨路投下 4.5 秒星阵：落阵禁锢并削双抗，持续减速伤敌并大幅提升圈内友军、小兵与防塔攻速；12 级结束再震。',
        detail:
          '在 920 码内任意目标点（中路可直援两翼防塔或双翼星坛）展开半径 240 码、持续 4.5 秒的天枢驰援阵：落阵瞬间造成魔法伤害、禁锢敌军 1.5/2.0 秒并削弱其 18%/25% 护甲与魔抗持续 4.5 秒；阵域持续期间敌军减速 30% 并共承受 4 跳阵压魔伤，圈内全部友方英雄、我方小兵与防御塔获得 +25%/32% 攻速（英雄/小兵另获 +22% 移速）。12 级（2 阶）阵域收束时再震出 50% 落阵伤害并再禁锢 0.8 秒，延长友军增益 2 秒。',
        whenToCast:
          '边路外塔或双翼星坛遭整波精英/首领压线时 920 码远距投阵，同时控敌破双抗并给边路随从、兵线与防塔集火提速。',
        whenNotToCast:
          '敌群已残血撤散或圈内无我方友军/兵线/防塔承接攻速增益时不要草率交大。',
        unlockLevel: 6,
        maxRank: 2,
        manaCost: [95, 105],
        cooldown: [50, 42],
        range: 920,
        radius: 240,
        duration: [4.5, 4.5],
        damageType: 'magic',
        baseValues: [135, 210],
        apRatio: 0.62,
        upgradeNote:
          '6/12 级强化：延长禁锢至 2.0 秒、双抗削弱升至 25%、友军/塔攻速升至 32%；12 级结阵收束再震 50% 伤害并再禁锢 0.8 秒。',
      },
    },
    recommendedItems: [
      'beacon_horn',
      'chronicle_codex',
      'void_prism',
      'astral_scepter',
    ],
    buildPaths: [
      {
        id: 'wayweaver_bastion',
        name: '策旗星枢',
        playstyleTag: '守塔·法阵',
        accentColor: '#A3E635',
        summary: '传令号叠高法强，强化策旗与天枢星阵持续压伤并拉满防塔守线火力。',
        items: [
          'beacon_horn',
          'chronicle_codex',
          'void_prism',
          'astral_scepter',
        ],
        synergyDoctrines: [
          'rapid_turrets',
          'fortify_craft',
          'beacon_resonance',
          'companion_protocol',
        ],
      },
      {
        id: 'wayweaver_weaver',
        name: '踏星织梭',
        playstyleTag: '推线·速攻',
        accentColor: '#38BDF8',
        summary: '踏星回蓝快速转线，配反曲弓高攻速高频触发织星梭减速破防与三连矢。',
        items: [
          'starstep_boots',
          'gale_recurve',
          'chronicle_codex',
          'void_prism',
        ],
        synergyDoctrines: [
          'woodland_ambush',
          'ult_aftershock',
          'grove_hunter',
          'bounty_warrant',
        ],
      },
    ],
  },
];

export const HERO_LIST: readonly HeroDefinition[] = deepFreeze(HERO_DEFINITIONS);

export const HERO_MAP: Readonly<Record<HeroId, HeroDefinition>> = deepFreeze(
  HERO_LIST.reduce(
    (acc, hero) => {
      acc[hero.id] = hero;
      return acc;
    },
    {} as Record<HeroId, HeroDefinition>,
  ),
);

export function getHeroDefinition(id: HeroId): HeroDefinition {
  if (!Object.prototype.hasOwnProperty.call(HERO_MAP, id)) {
    throw new Error(`Unknown hero id: ${String(id)}`);
  }
  return HERO_MAP[id];
}

const FALLBACK_BUILD_PATHS_CACHE = new WeakMap<
  HeroDefinition,
  readonly HeroBuildPath[]
>();

/**
 * 返回指定英雄可用的推荐出装路线列表（已配置多路线时直接返回只读表，否则稳定回退至单条默认推荐路线）。
 */
export function getHeroBuildPaths(
  heroOrId: HeroDefinition | HeroId,
): readonly HeroBuildPath[] {
  const hero =
    typeof heroOrId === 'string' ? getHeroDefinition(heroOrId) : heroOrId;
  if (hero.buildPaths && hero.buildPaths.length > 0) {
    return hero.buildPaths;
  }
  const cached = FALLBACK_BUILD_PATHS_CACHE.get(hero);
  if (cached) {
    return cached;
  }
  const fallback: readonly HeroBuildPath[] = deepFreeze([
    {
      id: `${hero.id}_default`,
      name: '标准推荐',
      playstyleTag: '均衡·推荐',
      accentColor: hero.signatureColor,
      summary: hero.oneLineRole,
      items: [...hero.recommendedItems],
    },
  ]);
  FALLBACK_BUILD_PATHS_CACHE.set(hero, fallback);
  return fallback;
}

/**
 * 返回指定技能槽在给定英雄等级时的阶数（未解锁返回 0）。
 */
export function getHeroSkillRankAtLevel(slot: SkillSlot, level: number): number {
  if (!Object.prototype.hasOwnProperty.call(SKILL_RANK_MILESTONES, slot)) {
    throw new Error(`Unknown skill slot: ${String(slot)}`);
  }
  if (!Number.isFinite(level) || level < 1) {
    return 0;
  }
  const effectiveLevel = Math.min(MAX_HERO_LEVEL, Math.floor(level));
  const milestones = SKILL_RANK_MILESTONES[slot];
  let rank = 0;
  for (const unlockAt of milestones) {
    if (effectiveLevel >= unlockAt) {
      rank += 1;
    }
  }
  return rank;
}

/**
 * 返回指定技能槽在给定英雄等级时对应的技能数组下标（未解锁返回 -1）。
 */
export function getSkillRankIndex(slot: SkillSlot, level: number): number {
  const rank = getHeroSkillRankAtLevel(slot, level);
  return rank > 0 ? rank - 1 : -1;
}
