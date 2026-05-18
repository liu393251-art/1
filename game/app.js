(() => {
  'use strict';

  const KEYS = {
    playerId: 'farm_player_id_v1',
    autoSave: 'farm_auto_save_v1',
    slots: 'farm_manual_saves_v1',
    db: 'farm_global_db_v1'
  };

  const DAY_MS = 600000;
  const SAVE_MS = 120000;
  const GRANT_MS = 10000;
  const CLOUD_SAVE_DEBOUNCE_MS = 1200;

  const cfg = window.FARM_CLOUD_CONFIG || {};
  const PLAYER_EMAIL = String(cfg.playerEmail || '').toLowerCase();
  const SUPABASE_URL = cfg.supabaseUrl || '';
  const SUPABASE_ANON_KEY = cfg.supabaseAnonKey || '';
  const REAL_GRANT_MS = Number(cfg.grantPollMs || GRANT_MS);

  const TABLE_PLAYERS = 'farm_players';
  const TABLE_SAVES = 'farm_saves';
  const TABLE_GRANTS = 'farm_grants';

  const SCENES = ['farm', 'forest', 'beach', 'mine', 'supermarket'];
  const SCENE_NAME = { farm: '农场', forest: '森林', beach: '海边', mine: '矿区', supermarket: '超市' };
  const TOOLS = ['播种', '浇水', '施肥', '除虫', '收获'];

  const WEATHER = {
    sunny: { label: '晴天', growth: 1.1, speed: 1, storm: 0 },
    rainy: { label: '雨天', growth: 1, speed: 0.92, storm: 0 },
    storm: { label: '暴风雨', growth: 0.9, speed: 0.84, storm: 0.13 }
  };

  const PLANT_NAMES = {
    '叶菜类': ['生菜', '菠菜', '小白菜', '油麦菜', '羽衣甘蓝', '芥蓝', '茼蒿', '莴苣', '空心菜', '苋菜', '香菜', '韭菜', '青梗菜', '苦菊', '紫甘蓝', '罗马生菜', '甘蓝', '小葱苗', '紫苏叶', '豌豆苗'],
    '根茎类': ['胡萝卜', '白萝卜', '甜菜', '土豆', '红薯', '山药', '洋葱', '大蒜', '芋头', '莲藕', '芜菁', '牛蒡', '姜', '芹菜根', '欧防风', '菊芋', '芜菁甘蓝', '紫胡萝卜', '迷你土豆', '彩虹甜菜'],
    '水果类': ['番茄', '黄瓜', '南瓜', '西瓜', '草莓', '蓝莓', '葡萄', '苹果', '梨', '桃子', '辣椒', '甜椒', '茄子', '玉米', '哈密瓜', '火龙果', '百香果', '樱桃', '柠檬', '橙子'],
    '花卉类': ['向日葵', '玫瑰', '郁金香', '雏菊', '薰衣草', '牡丹', '康乃馨', '满天星', '绣球', '铃兰', '鸢尾', '菊花', '风信子', '三色堇', '金盏花', '栀子花', '海棠花', '勿忘我', '月季', '荷花'],
    '香料类': ['薄荷', '迷迭香', '百里香', '鼠尾草', '牛至', '罗勒', '香蜂草', '龙蒿', '香茅', '茴香', '莳萝', '小茴香', '辣根', '花椒', '八角', '桂皮树皮', '丁香', '姜黄', '豆蔻', '香草荚']
  };

  const PLANT_RANGE = {
    '叶菜类': [2, 8],
    '根茎类': [6, 16],
    '水果类': [4, 20],
    '花卉类': [5, 22],
    '香料类': [3, 14]
  };

  function rint(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  function pickWeighted(arr) {
    const total = arr.reduce((s, i) => s + i.w, 0);
    let t = Math.random() * total;
    for (const x of arr) { t -= x.w; if (t <= 0) return x; }
    return arr[arr.length - 1];
  }

  function rollWeather() {
    const r = Math.random();
    if (r < 0.64) return 'sunny';
    if (r < 0.9) return 'rainy';
    return 'storm';
  }

  function levelByXp(xp) { return Math.max(1, Math.floor(Math.sqrt(xp / 90)) + 1); }

  function buildPlants() {
    const out = [];
    let idn = 1;
    Object.keys(PLANT_NAMES).forEach((cat, ci) => {
      const names = PLANT_NAMES[cat];
      const min = PLANT_RANGE[cat][0];
      const max = PLANT_RANGE[cat][1];
      names.forEach((name, i) => {
        let days = min + ((i * 3 + ci * 5) % (max - min + 1));
        if (i % 11 === 0) days = Math.max(days, 21 + (i % 4));
        const sell = Math.round((days * 2.8 + 8 + i * 0.25) * (days >= 11 ? 1.5 : 1));
        const seedCost = Math.max(3, Math.floor(sell * 0.35));
        const rare = days >= 21 || i % 17 === 0;
        out.push({
          id: 'plant_' + String(idn).padStart(3, '0'),
          name,
          category: cat,
          growDays: days,
          seedCost,
          baseSell: sell,
          baseYield: days >= 12 ? 3 : 2,
          rare,
          seedCurrency: rare ? 'jade' : 'coin',
          seedPackPrice: rare ? Math.max(2, Math.floor(seedCost / 8)) : seedCost * 4
        });
        idn += 1;
      });
    });
    return out;
  }

  const PLANTS = buildPlants();
  const PLANT_BY_ID = Object.fromEntries(PLANTS.map(p => [p.id, p]));
  const PLANT_BY_CAT = PLANTS.reduce((a, p) => { (a[p.category] ||= []).push(p); return a; }, {});

  function findPlantIdByName(n) {
    const hit = PLANTS.find(p => p.name === n);
    return hit ? hit.id : null;
  }

  const cropTomato = findPlantIdByName('番茄') || 'plant_041';
  const cropGrape = findPlantIdByName('葡萄') || 'plant_047';
  const cropStrawberry = findPlantIdByName('草莓') || 'plant_045';
  const cropCucumber = findPlantIdByName('黄瓜') || 'plant_042';

  const ANIMALS = [
    { id: 'chicken', name: '鸡', shelter: 'coop', coin: 120, jade: 0, out: { item: 'item_egg', qty: 2 } },
    { id: 'duck', name: '鸭', shelter: 'coop', coin: 160, jade: 0, out: { item: 'item_duck_egg', qty: 2 } },
    { id: 'cow', name: '牛', shelter: 'barn', coin: 680, jade: 0, out: { item: 'item_milk', qty: 2 } },
    { id: 'sheep', name: '羊', shelter: 'barn', coin: 520, jade: 0, out: { item: 'item_wool', qty: 2 } },
    { id: 'pig', name: '猪', shelter: 'barn', coin: 490, jade: 0, out: { item: 'item_truffle', qty: 1 } },
    { id: 'goat', name: '山羊', shelter: 'barn', coin: 430, jade: 0, out: { item: 'item_goat_milk', qty: 2 } },
    { id: 'alpaca', name: '羊驼', shelter: 'special_pen', coin: 0, jade: 18, out: { item: 'item_alpaca_fiber', qty: 2 } },
    { id: 'bee', name: '蜜蜂', shelter: 'hive', coin: 260, jade: 3, out: { item: 'item_honey', qty: 2 } },
    { id: 'silkworm', name: '蚕', shelter: 'silk_house', coin: 220, jade: 2, out: { item: 'item_silk', qty: 2 } },
    { id: 'horse', name: '马', shelter: 'stable', coin: 1200, jade: 8, out: { item: 'item_horse_mane', qty: 1 } },
    { id: 'ostrich', name: '鸵鸟', shelter: 'special_pen', coin: 900, jade: 7, out: { item: 'item_ostrich_egg', qty: 1 } },
    { id: 'turkey', name: '火鸡', shelter: 'coop', coin: 260, jade: 1, out: { item: 'item_turkey_egg', qty: 2 } }
  ];

  const SHELTERS = {
    coop: { name: '鸡舍', cost: { coin: 450, item_copper_ore: 8, item_wood: 12 } },
    barn: { name: '畜棚', cost: { coin: 980, item_iron_ore: 10, item_wood: 18 } },
    hive: { name: '蜂箱区', cost: { coin: 380, item_wood: 14, item_fiber: 10 } },
    silk_house: { name: '蚕房', cost: { coin: 420, item_wood: 8, item_herb: 10 } },
    stable: { name: '马厩', cost: { coin: 1500, item_silver_ore: 8, item_wood: 24 } },
    special_pen: { name: '特种围栏', cost: { coin: 1250, item_gold_ore: 4, item_wood: 18 } }
  };

  const RODS = [
    { name: '初级鱼竿', coin: 0, jade: 0 },
    { name: '中级鱼竿', coin: 480, jade: 0 },
    { name: '高级鱼竿', coin: 1300, jade: 8 },
    { name: '顶级鱼竿', coin: 0, jade: 36 }
  ];

  const FISH = [
    { id: 'fish_carp', name: '鲤鱼', rod: 0, value: 26, w: 15 },
    { id: 'fish_crucian', name: '鲫鱼', rod: 0, value: 22, w: 14 },
    { id: 'fish_mackerel', name: '鲭鱼', rod: 0, value: 32, w: 14 },
    { id: 'fish_sardine', name: '沙丁鱼', rod: 0, value: 20, w: 15 },
    { id: 'fish_seabass', name: '海鲈鱼', rod: 1, value: 58, w: 10 },
    { id: 'fish_tuna', name: '金枪鱼', rod: 1, value: 78, w: 7 },
    { id: 'fish_snapper', name: '红鲷鱼', rod: 1, value: 67, w: 8 },
    { id: 'fish_catfish', name: '鲶鱼', rod: 1, value: 54, w: 8 },
    { id: 'fish_puffer', name: '河豚', rod: 2, value: 95, w: 5 },
    { id: 'fish_koi', name: '观赏锦鲤', rod: 2, value: 140, w: 4 },
    { id: 'fish_sword', name: '剑鱼', rod: 2, value: 150, w: 4 },
    { id: 'fish_lion', name: '狮子鱼', rod: 2, value: 120, w: 4 },
    { id: 'fish_angler', name: '鮟鱇鱼', rod: 3, value: 220, w: 2 },
    { id: 'fish_dragon', name: '龙胆石斑', rod: 3, value: 260, w: 1 },
    { id: 'fish_moon', name: '月光蝶鱼', rod: 3, value: 310, w: 1 },
    { id: 'fish_crystal', name: '水晶海马', rod: 3, value: 420, w: 1 }
  ];

  const SHORE = [
    { id: 'shore_shell', name: '白贝壳', value: 14 }, { id: 'shore_conch', name: '海螺', value: 22 },
    { id: 'shore_star', name: '海星', value: 35 }, { id: 'shore_crab', name: '海蟹', value: 48 },
    { id: 'shore_lobster', name: '龙虾', value: 92 }, { id: 'shore_oyster', name: '生蚝', value: 44 },
    { id: 'shore_clam', name: '蛤蜊', value: 26 }, { id: 'shore_mussel', name: '贻贝', value: 24 },
    { id: 'shore_octopus', name: '小章鱼', value: 65 }, { id: 'shore_squid', name: '鱿鱼', value: 58 },
    { id: 'shore_coral', name: '珊瑚碎片', value: 72 }, { id: 'shore_seaweed', name: '海藻束', value: 16 },
    { id: 'shore_pearl', name: '珍珠贝', value: 150 }, { id: 'shore_urchin', name: '海胆', value: 76 },
    { id: 'shore_jelly', name: '海月胶', value: 55 }
  ];

  const WILD_VEG = [
    { id: 'wild_shepherd', name: '荠菜', value: 18 }, { id: 'wild_bracken', name: '蕨菜', value: 25 },
    { id: 'wild_chive', name: '野葱', value: 20 }, { id: 'wild_portulaca', name: '马齿苋', value: 16 },
    { id: 'wild_amaranth', name: '野苋菜', value: 18 }, { id: 'wild_bamboo', name: '竹笋', value: 34 },
    { id: 'wild_watercress', name: '野水芹', value: 24 }, { id: 'wild_fern', name: '山蕨芽', value: 28 },
    { id: 'wild_leaf', name: '山野青叶', value: 14 }, { id: 'wild_ginger', name: '野姜芽', value: 30 }
  ];

  const MUSH = [
    { id: 'mush_shiitake', name: '香菇', value: 32 }, { id: 'mush_matsutake', name: '松茸', value: 90 },
    { id: 'mush_bolete', name: '牛肝菌', value: 62 }, { id: 'mush_oyster', name: '平菇', value: 28 },
    { id: 'mush_black', name: '黑木耳', value: 34 }, { id: 'mush_white', name: '白玉菇', value: 38 },
    { id: 'mush_straw', name: '草菇', value: 26 }, { id: 'mush_morel', name: '羊肚菌', value: 130 },
    { id: 'mush_king', name: '杏鲍菇', value: 36 }, { id: 'mush_honey', name: '蜜环菌', value: 44 }
  ];

  const FOREST_ANIMALS = [
    { id: 'fa_rabbit', name: '兔子', to: 'rabbit', hunt: { item: 'item_rabbit_meat', qty: 1 }, sell: 85 },
    { id: 'fa_squirrel', name: '松鼠', to: null, hunt: { item: 'item_fur', qty: 1 }, sell: 70 },
    { id: 'fa_pheasant', name: '野鸡', to: 'chicken', hunt: { item: 'item_game_meat', qty: 1 }, sell: 95 },
    { id: 'fa_deer', name: '鹿', to: null, hunt: { item: 'item_deer_meat', qty: 2 }, sell: 180 },
    { id: 'fa_boar', name: '野猪', to: 'pig', hunt: { item: 'item_boar_meat', qty: 2 }, sell: 170 },
    { id: 'fa_quail', name: '鹌鹑', to: 'duck', hunt: { item: 'item_game_meat', qty: 1 }, sell: 92 },
    { id: 'fa_fox', name: '赤狐', to: null, hunt: { item: 'item_fur', qty: 2 }, sell: 210 },
    { id: 'fa_goose', name: '野鹅', to: 'duck', hunt: { item: 'item_game_meat', qty: 2 }, sell: 145 }
  ];

  const ORE = {
    1: [{ id: 'item_copper_ore', w: 70 }, { id: 'item_iron_ore', w: 20 }, { id: 'item_silver_ore', w: 9 }, { id: 'item_gold_ore', w: 1 }],
    2: [{ id: 'item_copper_ore', w: 55 }, { id: 'item_iron_ore', w: 30 }, { id: 'item_silver_ore', w: 13 }, { id: 'item_gold_ore', w: 2 }],
    3: [{ id: 'item_iron_ore', w: 45 }, { id: 'item_silver_ore', w: 32 }, { id: 'item_gold_ore', w: 18 }, { id: 'item_diamond', w: 5 }],
    4: [{ id: 'item_iron_ore', w: 28 }, { id: 'item_silver_ore', w: 36 }, { id: 'item_gold_ore', w: 25 }, { id: 'item_diamond', w: 11 }],
    5: [{ id: 'item_silver_ore', w: 34 }, { id: 'item_gold_ore', w: 40 }, { id: 'item_diamond', w: 26 }]
  };

  const ITEM = {
    item_copper_ore: { name: '铜矿', value: 28 }, item_iron_ore: { name: '铁矿', value: 46 },
    item_silver_ore: { name: '银矿', value: 78 }, item_gold_ore: { name: '金矿', value: 120 },
    item_diamond: { name: '钻石', value: 320 }, item_wood: { name: '木材', value: 12 },
    item_fiber: { name: '纤维', value: 15 }, item_herb: { name: '草本材料', value: 19 },
    item_egg: { name: '鸡蛋', value: 30 }, item_duck_egg: { name: '鸭蛋', value: 34 },
    item_milk: { name: '牛奶', value: 44 }, item_goat_milk: { name: '羊奶', value: 50 },
    item_wool: { name: '羊毛', value: 58 }, item_honey: { name: '蜂蜜', value: 40 },
    item_silk: { name: '蚕丝', value: 72 }, item_alpaca_fiber: { name: '羊驼纤维', value: 95 },
    item_horse_mane: { name: '马鬃', value: 80 }, item_ostrich_egg: { name: '鸵鸟蛋', value: 120 },
    item_turkey_egg: { name: '火鸡蛋', value: 42 }, item_truffle: { name: '黑松露', value: 105 },
    item_rabbit_meat: { name: '兔肉', value: 68 }, item_game_meat: { name: '野禽肉', value: 75 },
    item_deer_meat: { name: '鹿肉', value: 98 }, item_boar_meat: { name: '野猪肉', value: 88 },
    item_fur: { name: '皮毛', value: 72 },
    prod_tomato_sauce: { name: '番茄酱', value: 140 }, prod_dried_fruit: { name: '果干拼盘', value: 160 },
    prod_pickles: { name: '腌菜罐', value: 125 }, prod_cheese: { name: '奶酪', value: 170 },
    prod_butter: { name: '黄油', value: 150 }, prod_yogurt: { name: '酸奶杯', value: 158 },
    prod_sausage: { name: '香肠', value: 180 }, prod_jerky: { name: '风干肉', value: 210 },
    prod_fabric: { name: '布料', value: 220 }, prod_thread: { name: '毛线', value: 160 },
    prod_cake: { name: '蛋糕', value: 260 }, prod_mayo: { name: '蛋黄酱', value: 195 }
  };
  const RECIPES = [
    { id: 'r_tomato_sauce', name: '番茄酱', line: 'produce', inputs: { ['crop_' + cropTomato.replace('plant_', '')]: 3 }, out: { item: 'prod_tomato_sauce', qty: 1 }, days: 1 },
    { id: 'r_dried_fruit', name: '果干拼盘', line: 'produce', inputs: { ['crop_' + cropGrape.replace('plant_', '')]: 2, ['crop_' + cropStrawberry.replace('plant_', '')]: 2 }, out: { item: 'prod_dried_fruit', qty: 1 }, days: 2 },
    { id: 'r_pickles', name: '腌菜罐', line: 'produce', inputs: { ['crop_' + cropCucumber.replace('plant_', '')]: 3 }, out: { item: 'prod_pickles', qty: 1 }, days: 1 },
    { id: 'r_cheese', name: '奶酪', line: 'dairy', inputs: { item_milk: 3 }, out: { item: 'prod_cheese', qty: 1 }, days: 2 },
    { id: 'r_butter', name: '黄油', line: 'dairy', inputs: { item_milk: 2 }, out: { item: 'prod_butter', qty: 1 }, days: 1 },
    { id: 'r_yogurt', name: '酸奶杯', line: 'dairy', inputs: { item_goat_milk: 2 }, out: { item: 'prod_yogurt', qty: 1 }, days: 1 },
    { id: 'r_sausage', name: '香肠', line: 'meat', inputs: { item_game_meat: 2 }, out: { item: 'prod_sausage', qty: 1 }, days: 2 },
    { id: 'r_jerky', name: '风干肉', line: 'meat', inputs: { item_deer_meat: 1, item_boar_meat: 1 }, out: { item: 'prod_jerky', qty: 1 }, days: 2 },
    { id: 'r_fabric', name: '布料', line: 'textile', inputs: { item_wool: 2, item_silk: 1 }, out: { item: 'prod_fabric', qty: 1 }, days: 2 },
    { id: 'r_thread', name: '毛线', line: 'textile', inputs: { item_alpaca_fiber: 2 }, out: { item: 'prod_thread', qty: 1 }, days: 1 },
    { id: 'r_cake', name: '蛋糕', line: 'baking', inputs: { item_egg: 2, ['crop_' + cropStrawberry.replace('plant_', '')]: 2 }, out: { item: 'prod_cake', qty: 1 }, days: 2 },
    { id: 'r_mayo', name: '蛋黄酱', line: 'baking', inputs: { item_egg: 2 }, out: { item: 'prod_mayo', qty: 1 }, days: 1 }
  ];

  const LINES = {
    produce: { name: '果蔬产线', unlock: { level: 3, orders: 0, cost: { coin: 900, item_iron_ore: 6 } } },
    dairy: { name: '奶制品产线', unlock: { level: 5, orders: 4, cost: { coin: 1600, item_silver_ore: 8 } } },
    meat: { name: '肉制品产线', unlock: { level: 6, orders: 8, cost: { coin: 2200, item_gold_ore: 6 } } },
    textile: { name: '纺织产线', unlock: { level: 7, orders: 10, cost: { coin: 2500, item_silver_ore: 10, item_silk: 8 } } },
    baking: { name: '烘焙产线', unlock: { level: 8, orders: 14, cost: { coin: 3200, item_gold_ore: 8, item_diamond: 2 } } }
  };

  const LAND_COST = [
    { coin: 120, item_copper_ore: 1 }, { coin: 140, item_copper_ore: 1 }, { coin: 165, item_copper_ore: 2 },
    { coin: 195, item_iron_ore: 1 }, { coin: 230, item_iron_ore: 2 }, { coin: 270, item_iron_ore: 2 },
    { coin: 320, item_silver_ore: 1 }, { coin: 380, item_silver_ore: 2 }, { coin: 450, item_silver_ore: 2 },
    { coin: 520, item_gold_ore: 1 }, { coin: 620, item_gold_ore: 1, item_silver_ore: 2 }, { coin: 760, item_gold_ore: 2 },
    { coin: 920, item_gold_ore: 2, item_diamond: 1 }, { coin: 1100, item_diamond: 1 }, { coin: 1280, item_diamond: 1, item_gold_ore: 2 },
    { coin: 1480, item_diamond: 2 }, { coin: 1700, item_diamond: 2, item_gold_ore: 3 }, { coin: 1960, item_diamond: 2, item_gold_ore: 4 },
    { coin: 2300, item_diamond: 3, item_gold_ore: 4 }, { coin: 2600, item_diamond: 3, item_gold_ore: 5 }
  ];

  function now() { return new Date().toISOString(); }

  let forcedPlayerId = null;
  let cloudAutoSaveCache = null;
  let cloudAutoLoaded = false;
  let cloudManualSlotsCache = [null, null, null];
  let cloudSlotsLoaded = false;
  let cloudSaveTimer = null;
  let sb = null;
  let authUser = null;
  let cloudReady = false;

  function buildPlayerIdFromAuth(uid) {
    return 'P' + String(uid || '').replace(/-/g, '').slice(0, 12).toUpperCase();
  }

  function playerId() {
    if (forcedPlayerId) {
      localStorage.setItem(KEYS.playerId, forcedPlayerId);
      return forcedPlayerId;
    }
    const old = localStorage.getItem(KEYS.playerId);
    if (old) return old;
    const id = 'P' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
    localStorage.setItem(KEYS.playerId, id);
    return id;
  }

  function plotsInit() {
    return Array.from({ length: 36 }).map((_, i) => ({
      unlocked: i < 16,
      cropId: null,
      age: 0,
      watered: false,
      fert: 0,
      pest: false,
      damaged: false
    }));
  }

  function initState() {
    const seeds = {};
    for (let i = 0; i < 5; i += 1) seeds[PLANTS[i].id] = 8;
    return {
      v: 1,
      player: {
        id: playerId(),
        coins: 900,
        jade: 16,
        xp: 0,
        scene: 'farm',
        x: 180,
        y: 410,
        sensitivity: 1,
        cat: '叶菜类',
        plantId: PLANTS[0].id,
        recipeId: RECIPES[0].id
      },
      world: {
        day: 1,
        dayMs: 0,
        weather: rollWeather(),
        tomorrow: rollWeather(),
        lastTick: Date.now(),
        marketRunDay: 0,
        nextForest: 3,
        nextBeach: 2
      },
      farm: {
        rows: 6,
        cols: 6,
        unlocked: 16,
        stormGuard: false,
        plots: plotsInit()
      },
      seeds,
      inv: { item_wood: 20, item_fiber: 15, item_herb: 12 },
      animals: { shelters: {}, counts: {}, caredDay: 0 },
      fish: { rod: 0 },
      explore: { forestNodes: [], forestAnimals: [], beachNodes: [], forestMode: 'capture', mineLevel: 1 },
      buildings: { factory: false, market: true },
      factory: {
        lines: { produce: { unlocked: false }, dairy: { unlocked: false }, meat: { unlocked: false }, textile: { unlocked: false }, baking: { unlocked: false } },
        queue: []
      },
      market: { prices: {}, report: null, crowd: [] },
      unlocks: { forest: false, beach: false, mine: false, animals: false, factory: false, supermarket: true },
      quest: { current: 0, done: [] },
      ach: { done: {} },
      stats: {
        planted: 0,
        harvested: 0,
        watered: 0,
        fertilized: 0,
        pestCleared: 0,
        coinsEarned: 0,
        uniquePlants: {},
        fishBook: {},
        marketRuns: 0,
        processed: 0,
        maxMine: 1,
        copperSpent: 0,
        stormHits: 0
      },
      notices: []
    };
  }

  function dbDefault() {
    return {
      version: 1,
      players: {},
      grants: [],
      grantLogs: [],
      adminUsers: [{ username: 'developer', passwordHash: null, passwordPlainFallback: 'Farm@2026!' }]
    };
  }

  function getDB() {
    try {
      const raw = localStorage.getItem(KEYS.db);
      if (!raw) { const d = dbDefault(); localStorage.setItem(KEYS.db, JSON.stringify(d)); return d; }
      const d = JSON.parse(raw);
      d.players ||= {};
      d.grants ||= [];
      d.grantLogs ||= [];
      d.adminUsers ||= dbDefault().adminUsers;
      return d;
    } catch (_) {
      const d = dbDefault();
      localStorage.setItem(KEYS.db, JSON.stringify(d));
      return d;
    }
  }

  function putDB(db) { localStorage.setItem(KEYS.db, JSON.stringify(db)); }

  function cloudConfigReady() {
    return SUPABASE_URL && SUPABASE_URL !== 'REPLACE_WITH_YOUR_SUPABASE_URL' && SUPABASE_ANON_KEY && SUPABASE_ANON_KEY !== 'REPLACE_WITH_YOUR_SUPABASE_ANON_KEY';
  }

  function requireSb() {
    if (!window.supabase || !window.supabase.createClient) throw new Error('Supabase SDK 未加载');
    if (!cloudConfigReady()) throw new Error('请先在 shared/cloud-config.js 填写 Supabase URL 和 Anon Key');
    if (!sb) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    return sb;
  }

  function queueCloudSave(slot, payload) {
    if (!cloudReady || !authUser) return;
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(async () => {
      try {
        const client = requireSb();
        const { error } = await client.from(TABLE_SAVES).upsert({
          player_id: state.player.id,
          slot,
          payload,
          updated_at: now()
        }, { onConflict: 'player_id,slot' });
        if (error) console.warn('cloud save fail', error.message);
      } catch (err) {
        console.warn('cloud save error', err);
      }
    }, CLOUD_SAVE_DEBOUNCE_MS);
  }

  async function ensureCloudPlayerRow() {
    const client = requireSb();
    const id = buildPlayerIdFromAuth(authUser.id);
    forcedPlayerId = id;
    const email = String(authUser.email || '').toLowerCase();
    const level = levelByXp(state?.player?.xp || 0);
    const { error } = await client.from(TABLE_PLAYERS).upsert({
      player_id: id,
      auth_uid: authUser.id,
      email,
      coins: state?.player?.coins || 0,
      jade: state?.player?.jade || 0,
      day: state?.world?.day || 1,
      level,
      progress: {
        land: (state?.farm?.unlocked || 16) + '/36',
        quests: (state?.quest?.done?.length || 0) + '/' + QUESTS.length,
        ach: (Object.keys(state?.ach?.done || {}).length) + '/' + ACH.length
      },
      updated_at: now()
    }, { onConflict: 'player_id' });
    if (error) throw error;
  }

  async function cloudLoadSaves() {
    const client = requireSb();
    const { data, error } = await client.from(TABLE_SAVES).select('slot,payload').eq('player_id', forcedPlayerId);
    if (error) throw error;
    cloudAutoSaveCache = null;
    cloudManualSlotsCache = [null, null, null];
    cloudAutoLoaded = true;
    cloudSlotsLoaded = true;
    for (const row of data || []) {
      if (row.slot === 0) cloudAutoSaveCache = row.payload;
      if (row.slot >= 1 && row.slot <= 3) cloudManualSlotsCache[row.slot - 1] = row.payload;
    }
  }

  async function applyCloudGrants() {
    if (!cloudReady || !authUser) return;
    const client = requireSb();
    const { data, error } = await client
      .from(TABLE_GRANTS)
      .select('id,coins,jade,reason,created_at')
      .eq('player_id', state.player.id)
      .eq('applied', false)
      .order('created_at', { ascending: true });
    if (error) {
      console.warn('query grants fail', error.message);
      return;
    }
    const rows = data || [];
    if (!rows.length) return;

    let gainCoin = 0;
    let gainJade = 0;
    const ids = [];
    for (const g of rows) {
      ids.push(g.id);
      gainCoin += Number(g.coins || 0);
      gainJade += Number(g.jade || 0);
    }

    if (gainCoin || gainJade) {
      state.player.coins += gainCoin;
      state.player.jade += gainJade;
      state.notices.push({ time: now(), text: '开发者赠送了你 ' + gainCoin + ' 金币 / ' + gainJade + ' 绿玉' });
      toast('收到赠送: +' + gainCoin + '金币 +' + gainJade + '绿玉');
      fx.spawn(195, 110, '+' + gainCoin + '金币 +' + gainJade + '绿玉', '#7fffd4');
      renderHUD();
      renderTab();
    }

    const { error: rpcErr } = await client.rpc('farm_apply_grants', { grant_ids: ids });
    if (rpcErr) console.warn('apply grants rpc fail', rpcErr.message);
  }

  function itemMeta(id) {
    if (ITEM[id]) return ITEM[id];
    if (id.startsWith('crop_')) {
      const pid = id.replace('crop_', 'plant_');
      const p = PLANT_BY_ID[pid];
      if (p) return { name: p.name, value: p.baseSell };
    }
    const f = FISH.find(x => x.id === id); if (f) return { name: f.name, value: f.value };
    const s = SHORE.find(x => x.id === id); if (s) return { name: s.name, value: s.value };
    const w = WILD_VEG.find(x => x.id === id); if (w) return { name: w.name, value: w.value };
    const m = MUSH.find(x => x.id === id); if (m) return { name: m.name, value: m.value };
    return { name: id, value: 20 };
  }

  function addItem(id, n) { if (n > 0) state.inv[id] = (state.inv[id] || 0) + n; }
  function removeItem(id, n) {
    if ((state.inv[id] || 0) < n) return false;
    state.inv[id] -= n;
    if (state.inv[id] <= 0) delete state.inv[id];
    return true;
  }

  function canPay(cost) {
    if (state.player.coins < (cost.coin || 0)) return false;
    if (state.player.jade < (cost.jade || 0)) return false;
    for (const [k, v] of Object.entries(cost)) {
      if (k === 'coin' || k === 'jade') continue;
      if ((state.inv[k] || 0) < v) return false;
    }
    return true;
  }

  function pay(cost, trackCopper) {
    if (!canPay(cost)) return false;
    state.player.coins -= cost.coin || 0;
    state.player.jade -= cost.jade || 0;
    for (const [k, v] of Object.entries(cost)) {
      if (k === 'coin' || k === 'jade') continue;
      state.inv[k] -= v;
      if (state.inv[k] <= 0) delete state.inv[k];
      if (trackCopper && k === 'item_copper_ore') state.stats.copperSpent += v;
    }
    return true;
  }

  const QUESTS = [
    { id: 'q1', text: '完成第一次播种', ok: s => s.stats.planted >= 1, reward: { coin: 180, seeds: { [PLANTS[0].id]: 5 } }, unlock: ['forest'] },
    { id: 'q2', text: '完成第一次收获', ok: s => s.stats.harvested >= 1, reward: { coin: 280, jade: 2 }, unlock: ['beach', 'mine'] },
    { id: 'q3', text: '累计采到10个铜矿', ok: s => (s.inv.item_copper_ore || 0) + s.stats.copperSpent >= 10, reward: { coin: 350, item: { item_wood: 12 } }, unlock: ['animals'] },
    { id: 'q4', text: '建造一座鸡舍', ok: s => !!s.animals.shelters.coop, reward: { coin: 420, jade: 3 }, unlock: [] },
    { id: 'q5', text: '建造加工厂', ok: s => s.buildings.factory, reward: { coin: 680, item: { item_iron_ore: 8 } }, unlock: ['factory'] },
    { id: 'q6', text: '完成第一笔超市营业', ok: s => s.stats.marketRuns >= 1, reward: { coin: 900, jade: 4 }, unlock: [] },
    { id: 'q7', text: '达成玩家等级8', ok: s => levelByXp(s.player.xp) >= 8, reward: { coin: 1400, jade: 6 }, unlock: [] }
  ];

  const ACH = [
    { id: 'a_crop_100', name: '百草园主', desc: '种植过全部100种植物', ok: s => Object.keys(s.stats.uniquePlants).length >= 100, reward: { jade: 25 } },
    { id: 'a_fish_all', name: '海钓大师', desc: '收集全部鱼类图鉴', ok: s => Object.keys(s.stats.fishBook).length >= FISH.length, reward: { jade: 18 } },
    { id: 'a_wealth_100k', name: '金币大亨', desc: '累计赚取100000金币', ok: s => s.stats.coinsEarned >= 100000, reward: { jade: 20 } },
    { id: 'a_land_full', name: '开垦狂人', desc: '开垦全部土地', ok: s => s.farm.unlocked >= 36, reward: { coin: 5000, jade: 8 } },
    { id: 'a_lines_full', name: '工业农场', desc: '解锁全部加工产线', ok: s => Object.values(s.factory.lines).every(x => x.unlocked), reward: { jade: 12 } },
    { id: 'a_mine_deep', name: '深矿探索者', desc: '矿洞到达第5层', ok: s => s.stats.maxMine >= 5, reward: { coin: 2200, jade: 6 } },
    { id: 'a_market_20', name: '超市金牌店长', desc: '完成20次超市营业结算', ok: s => s.stats.marketRuns >= 20, reward: { coin: 6800 } },
    { id: 'a_animal_50', name: '动物朋友', desc: '累计拥有50只动物', ok: s => Object.values(s.animals.counts).reduce((a, b) => a + b, 0) >= 50, reward: { jade: 10 } },
    { id: 'a_day_50', name: '勤劳农夫', desc: '达到游戏第50天', ok: s => s.world.day >= 50, reward: { coin: 2800 } },
    { id: 'a_factory_30', name: '流水线专家', desc: '完成30次加工订单', ok: s => s.stats.processed >= 30, reward: { jade: 8 } }
  ];

  function rewardGive(rew) {
    if (!rew) return;
    if (rew.coin) { state.player.coins += rew.coin; state.stats.coinsEarned += rew.coin; }
    if (rew.jade) state.player.jade += rew.jade;
    if (rew.seeds) Object.entries(rew.seeds).forEach(([id, n]) => state.seeds[id] = (state.seeds[id] || 0) + n);
    if (rew.item) Object.entries(rew.item).forEach(([id, n]) => addItem(id, n));
  }

  function syncPlayer() {
    if (!cloudReady || !authUser) return;
    const payload = {
      player_id: state.player.id,
      auth_uid: authUser.id,
      email: String(authUser.email || '').toLowerCase(),
      coins: state.player.coins,
      jade: state.player.jade,
      day: state.world.day,
      level: levelByXp(state.player.xp),
      progress: {
        land: state.farm.unlocked + '/36',
        quests: state.quest.done.length + '/' + QUESTS.length,
        ach: Object.keys(state.ach.done).length + '/' + ACH.length
      },
      updated_at: now()
    };
    requireSb().from(TABLE_PLAYERS).upsert(payload, { onConflict: 'player_id' }).then(({ error }) => {
      if (error) console.warn('sync player fail', error.message);
    });
  }

  function checkGrants() {
    if (!cloudReady || !authUser) return;
    applyCloudGrants().then(() => syncPlayer()).catch((err) => console.warn('check grants fail', err));
  }

  let state = initState();
  const canvas = document.getElementById('worldCanvas');
  const ctx = canvas.getContext('2d');
  const tabContent = document.getElementById('tabContent');
  const toastEl = document.getElementById('toast');
  const modal = document.getElementById('modal');
  const modalCard = document.getElementById('modalCard');

  const rt = {
    tab: 'farm',
    tool: 0,
    mx: 0,
    my: 0,
    lastTs: 0,
    pointerId: null,
    toastTimer: null,
    saveTimer: null,
    grantTimer: null
  };

  class FxPool {
    constructor(n) { this.items = Array.from({ length: n }).map(() => ({ on: false, x: 0, y: 0, t: '', c: '#fff', ttl: 0 })); }
    spawn(x, y, t, c) { const s = this.items.find(i => !i.on) || this.items[0]; s.on = true; s.x = x; s.y = y; s.t = t; s.c = c || '#fff'; s.ttl = 1.2; }
    update(dt) { this.items.forEach(i => { if (!i.on) return; i.ttl -= dt; i.y -= 20 * dt; if (i.ttl <= 0) i.on = false; }); }
    draw(g) { g.save(); g.font = '12px sans-serif'; g.textAlign = 'center'; this.items.forEach(i => { if (!i.on) return; g.globalAlpha = clamp(i.ttl / 1.2, 0, 1); g.fillStyle = i.c; g.fillText(i.t, i.x, i.y); }); g.restore(); }
  }

  const fx = new FxPool(64);

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(rt.toastTimer);
    rt.toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1800);
  }

  function modalOpen(html) { modalCard.innerHTML = html; modal.hidden = false; }
  function modalClose() { modal.hidden = true; }
  modal.addEventListener('click', e => { if (e.target === modal) modalClose(); });
  function saveAuto() {
    const payload = { at: now(), state: JSON.parse(JSON.stringify(state)) };
    cloudAutoSaveCache = payload;
    localStorage.setItem(KEYS.autoSave, JSON.stringify(payload));
    queueCloudSave(0, payload);
  }

  function loadAuto() {
    if (cloudAutoLoaded && cloudAutoSaveCache && cloudAutoSaveCache.state) return cloudAutoSaveCache;
    try {
      const r = localStorage.getItem(KEYS.autoSave);
      if (!r) return null;
      const p = JSON.parse(r);
      return p && p.state ? p : null;
    } catch (_) {
      return null;
    }
  }

  function loadSlots() {
    if (cloudSlotsLoaded && Array.isArray(cloudManualSlotsCache) && cloudManualSlotsCache.length === 3) {
      return cloudManualSlotsCache.slice(0, 3);
    }
    try {
      const r = localStorage.getItem(KEYS.slots);
      if (!r) return [null, null, null];
      const a = JSON.parse(r);
      if (!Array.isArray(a)) return [null, null, null];
      while (a.length < 3) a.push(null);
      return a.slice(0, 3);
    } catch (_) {
      return [null, null, null];
    }
  }

  function saveSlots(slots) {
    cloudManualSlotsCache = slots.slice(0, 3);
    localStorage.setItem(KEYS.slots, JSON.stringify(cloudManualSlotsCache));
    cloudManualSlotsCache.forEach((slotPayload, idx) => {
      if (!cloudReady || !authUser) return;
      if (!slotPayload) {
        requireSb().from(TABLE_SAVES).delete().eq('player_id', state.player.id).eq('slot', idx + 1).then(({ error }) => {
          if (error) console.warn('delete cloud slot fail', error.message);
        });
        return;
      }
      queueCloudSave(idx + 1, slotPayload);
    });
  }

  function restore(s) {
    state = s;
    if (forcedPlayerId) state.player.id = forcedPlayerId;
    state.notices ||= [];
    state.market.crowd ||= [];
    state.world.lastTick = Date.now();
    if (!state.farm.unlocked) state.farm.unlocked = state.farm.plots.filter(p => p.unlocked).length;
    renderHUD();
    renderTab();
    syncPlayer();
  }

  function saveSlot(i) {
    const slots = loadSlots();
    slots[i] = { at: now(), day: state.world.day, coins: state.player.coins, jade: state.player.jade, state: JSON.parse(JSON.stringify(state)) };
    saveSlots(slots);
    toast('已保存到存档位 ' + (i + 1));
    renderTab();
  }

  function loadSlot(i) {
    const slots = loadSlots();
    if (!slots[i] || !slots[i].state) { toast('该存档位为空'); return; }
    restore(slots[i].state);
    toast('已读取存档位 ' + (i + 1));
  }

  function seedCount(pid) { return state.seeds[pid] || 0; }

  function buySeeds(pid) {
    const p = PLANT_BY_ID[pid];
    if (!p) return;
    const pack = p.rare ? 3 : 8;
    if (p.seedCurrency === 'jade') {
      if (state.player.jade < p.seedPackPrice) return toast('绿玉不足');
      state.player.jade -= p.seedPackPrice;
    } else {
      if (state.player.coins < p.seedPackPrice) return toast('金币不足');
      state.player.coins -= p.seedPackPrice;
    }
    state.seeds[pid] = seedCount(pid) + pack;
    toast('购买' + p.name + '种子 x' + pack);
    renderHUD();
    renderTab();
  }

  function tryPlant(i, pid) {
    const plot = state.farm.plots[i];
    if (!plot || !plot.unlocked || plot.cropId) return false;
    if (seedCount(pid) <= 0) return false;
    state.seeds[pid] -= 1;
    plot.cropId = pid;
    plot.age = 0;
    plot.watered = false;
    plot.fert = 0;
    plot.pest = false;
    plot.damaged = false;
    state.stats.planted += 1;
    state.stats.uniquePlants[pid] = true;
    state.player.xp += 6;
    return true;
  }

  function tryWater(i) {
    const p = state.farm.plots[i];
    if (!p || !p.unlocked || !p.cropId || p.damaged || p.watered) return false;
    p.watered = true;
    state.stats.watered += 1;
    state.player.xp += 2;
    return true;
  }

  function tryFert(i) {
    const p = state.farm.plots[i];
    if (!p || !p.unlocked || !p.cropId || p.damaged || p.fert >= 3) return false;
    p.fert += 1;
    state.stats.fertilized += 1;
    state.player.xp += 3;
    return true;
  }

  function tryPest(i) {
    const p = state.farm.plots[i];
    if (!p || !p.unlocked || !p.cropId || !p.pest) return false;
    p.pest = false;
    state.stats.pestCleared += 1;
    state.player.xp += 2;
    return true;
  }

  function tryHarvest(i) {
    const p = state.farm.plots[i];
    if (!p || !p.unlocked || !p.cropId) return 0;
    const crop = PLANT_BY_ID[p.cropId];
    if (!crop || p.age < crop.growDays) return 0;
    let qty = crop.baseYield + Math.floor(p.fert * 0.7);
    if (p.damaged) qty = Math.max(1, Math.floor(qty * 0.35));
    addItem('crop_' + p.cropId.replace('plant_', ''), qty);
    state.stats.harvested += qty;
    state.player.xp += 12;
    p.cropId = null;
    p.age = 0;
    p.watered = false;
    p.fert = 0;
    p.pest = false;
    p.damaged = false;
    return qty;
  }

  function allOp(kind) {
    let hit = 0;
    if (kind === 'plant') {
      for (let i = 0; i < state.farm.plots.length; i += 1) if (tryPlant(i, state.player.plantId)) hit += 1;
      toast(hit ? '批量播种 ' + hit + ' 块' : '无可播种地块或种子不足');
    }
    if (kind === 'water') {
      for (let i = 0; i < state.farm.plots.length; i += 1) if (tryWater(i)) hit += 1;
      toast(hit ? '已浇水 ' + hit + ' 块' : '没有需要浇水的作物');
    }
    if (kind === 'fert') {
      for (let i = 0; i < state.farm.plots.length; i += 1) if (tryFert(i)) hit += 1;
      toast(hit ? '已施肥 ' + hit + ' 块' : '没有可施肥地块');
    }
    if (kind === 'pest') {
      for (let i = 0; i < state.farm.plots.length; i += 1) if (tryPest(i)) hit += 1;
      toast(hit ? '已除虫 ' + hit + ' 块' : '没有虫害');
    }
    if (kind === 'harvest') {
      let total = 0;
      for (let i = 0; i < state.farm.plots.length; i += 1) { const q = tryHarvest(i); if (q) { hit += 1; total += q; } }
      toast(hit ? '收获 ' + hit + ' 块，共' + total + '份' : '暂无成熟作物');
    }
    renderHUD();
    renderTab();
    questCheck();
    achCheck();
  }

  function unlockLand() {
    if (state.farm.unlocked >= 36) return toast('全部土地已开垦');
    const idx = state.farm.unlocked - 16;
    const cost = LAND_COST[idx] || LAND_COST[LAND_COST.length - 1];
    if (!pay(cost, true)) return toast('开垦材料不足');
    const plot = state.farm.plots.find(x => !x.unlocked);
    if (!plot) return;
    plot.unlocked = true;
    state.farm.unlocked += 1;
    state.player.xp += 20;
    toast('开垦成功 +1 地块');
    renderHUD();
    renderTab();
    achCheck();
  }

  function buildGuard() {
    if (state.farm.stormGuard) return toast('防护设施已建造');
    if (!pay({ coin: 1800, item_iron_ore: 12, item_wood: 24 })) return toast('建造材料不足');
    state.farm.stormGuard = true;
    state.player.xp += 120;
    toast('已建造防暴风雨设施');
    renderHUD();
    renderTab();
  }

  function buildShelter(id) {
    if (state.animals.shelters[id]) return toast('该棚舍已建造');
    const c = SHELTERS[id];
    if (!c) return;
    if (!pay(c.cost)) return toast('棚舍材料不足');
    state.animals.shelters[id] = true;
    state.player.xp += 60;
    toast('建成 ' + c.name);
    renderHUD();
    renderTab();
    questCheck();
  }

  function buyAnimal(id) {
    if (!state.unlocks.animals) return toast('先推进主线解锁养殖系统');
    const a = ANIMALS.find(x => x.id === id);
    if (!a) return;
    if (!state.animals.shelters[a.shelter]) return toast('需要先建造' + SHELTERS[a.shelter].name);
    if (!pay({ coin: a.coin, jade: a.jade })) return toast('货币不足');
    state.animals.counts[id] = (state.animals.counts[id] || 0) + 1;
    state.player.xp += 18;
    toast('购买了 ' + a.name);
    renderHUD();
    renderTab();
    achCheck();
  }

  function careAnimals() {
    const total = Object.values(state.animals.counts).reduce((a, b) => a + b, 0);
    if (!total) return toast('你还没有动物');
    state.animals.caredDay = state.world.day;
    state.player.xp += 8;
    toast('已照料 ' + total + ' 只动物');
    renderHUD();
  }

  function canGo(scene) { return scene === 'farm' || scene === 'supermarket' || !!state.unlocks[scene]; }

  function sceneSet(scene) {
    if (!canGo(scene)) return toast('该区域尚未解锁');
    state.player.scene = scene;
    state.player.x = 190;
    state.player.y = 415;
    renderHUD();
    renderTab();
  }

  function sceneNext() {
    const idx = SCENES.indexOf(state.player.scene);
    for (let i = 1; i <= SCENES.length; i += 1) {
      const s = SCENES[(idx + i) % SCENES.length];
      if (canGo(s)) { sceneSet(s); toast('切换到 ' + SCENE_NAME[s]); return; }
    }
  }

  function rodUpgrade() {
    if (state.fish.rod >= RODS.length - 1) return toast('鱼竿已满级');
    const n = RODS[state.fish.rod + 1];
    if (!pay({ coin: n.coin, jade: n.jade })) return toast('货币不足');
    state.fish.rod += 1;
    state.player.xp += 40;
    toast('已升级为' + n.name);
    renderHUD();
    renderTab();
  }

  function fishOnce() {
    if (state.player.scene !== 'beach') return toast('需要前往海边钓鱼');
    const can = FISH.filter(f => f.rod <= state.fish.rod);
    const one = pickWeighted(can.map(f => ({ ...f, w: f.w })));
    addItem(one.id, 1);
    state.stats.fishBook[one.id] = true;
    state.player.xp += 10;
    fx.spawn(state.player.x, state.player.y - 20, '钓到 ' + one.name, '#ffe39c');
    toast('钓到 ' + one.name);
    renderTab();
    achCheck();
  }
  function spawnBeach(force) {
    if (!force && state.world.day < state.world.nextBeach) return;
    const n = rint(6, 10);
    const arr = [];
    for (let i = 0; i < n; i += 1) {
      const pick = SHORE[rint(0, SHORE.length - 1)];
      arr.push({ id: pick.id + '_' + Date.now() + '_' + i, itemId: pick.id, x: rint(60, 320), y: rint(180, 430) });
    }
    state.explore.beachNodes = arr;
    state.world.nextBeach = state.world.day + rint(2, 4);
  }

  function collectBeach(id) {
    const i = state.explore.beachNodes.findIndex(x => x.id === id);
    if (i < 0) return;
    const n = state.explore.beachNodes[i];
    addItem(n.itemId, 1);
    state.explore.beachNodes.splice(i, 1);
    state.player.xp += 5;
    toast('获得 ' + itemMeta(n.itemId).name);
    renderTab();
  }

  function spawnForest(force) {
    if (!force && state.world.day < state.world.nextForest) return;
    const forage = [];
    const animals = [];
    const fn = rint(10, 16);
    const an = rint(4, 8);
    for (let i = 0; i < fn; i += 1) {
      const list = Math.random() < 0.5 ? WILD_VEG : MUSH;
      const pick = list[rint(0, list.length - 1)];
      forage.push({ id: 'fr_' + Date.now() + '_' + i, itemId: pick.id, x: rint(40, 340), y: rint(120, 440) });
    }
    for (let i = 0; i < an; i += 1) {
      const pick = FOREST_ANIMALS[rint(0, FOREST_ANIMALS.length - 1)];
      animals.push({ id: 'fa_' + Date.now() + '_' + i, animalId: pick.id, x: rint(60, 320), y: rint(140, 450) });
    }
    state.explore.forestNodes = forage;
    state.explore.forestAnimals = animals;
    state.world.nextForest = state.world.day + rint(2, 5);
  }

  function collectForest(id) {
    const i = state.explore.forestNodes.findIndex(x => x.id === id);
    if (i < 0) return;
    const n = state.explore.forestNodes[i];
    addItem(n.itemId, 1);
    state.explore.forestNodes.splice(i, 1);
    state.player.xp += 4;
    toast('采集: ' + itemMeta(n.itemId).name);
    renderTab();
  }

  function interactForestAnimal(id) {
    const i = state.explore.forestAnimals.findIndex(x => x.id === id);
    if (i < 0) return;
    const node = state.explore.forestAnimals[i];
    const a = FOREST_ANIMALS.find(x => x.id === node.animalId);
    if (!a) return;

    if (state.explore.forestMode === 'capture') {
      if (Math.random() < 0.68) {
        if (a.to && ANIMALS.some(x => x.id === a.to)) {
          state.animals.counts[a.to] = (state.animals.counts[a.to] || 0) + 1;
          toast('捕捉成功: ' + a.name + ' 已加入养殖');
        } else {
          addItem('item_fur', 1);
          toast('捕捉' + a.name + '，获得皮毛');
        }
      } else {
        toast('捕捉失败: ' + a.name + '跑掉了');
      }
    } else if (state.explore.forestMode === 'sell') {
      state.player.coins += a.sell;
      state.stats.coinsEarned += a.sell;
      toast('售卖' + a.name + ' +' + a.sell + '金币');
    } else {
      addItem(a.hunt.item, a.hunt.qty);
      toast('狩猎获得 ' + itemMeta(a.hunt.item).name + ' x' + a.hunt.qty);
    }

    state.explore.forestAnimals.splice(i, 1);
    state.player.xp += 7;
    renderHUD();
    renderTab();
    achCheck();
  }

  function mineOnce() {
    if (state.player.scene !== 'mine') return toast('请前往矿区采矿');
    const lv = state.explore.mineLevel;
    const t = ORE[lv];
    if (!t) return;
    const n = rint(1, 3);
    for (let i = 0; i < n; i += 1) addItem(pickWeighted(t).id, 1);
    if (Math.random() < 0.35) addItem('item_wood', 1);
    if (Math.random() < 0.25) addItem('item_fiber', 1);
    if (Math.random() < 0.18) addItem('item_herb', 1);
    state.player.xp += 9;
    state.stats.maxMine = Math.max(state.stats.maxMine, lv);
    toast('采矿成功（矿层' + lv + '）');
    renderTab();
    questCheck();
    achCheck();
  }

  function setMineLv(v) {
    state.explore.mineLevel = clamp(v, 1, 5);
    state.stats.maxMine = Math.max(state.stats.maxMine, state.explore.mineLevel);
    renderTab();
    achCheck();
  }

  function buildFactory() {
    if (state.buildings.factory) return toast('加工厂已建成');
    if (!pay({ coin: 2600, item_iron_ore: 18, item_wood: 30 })) return toast('加工厂建造材料不足');
    state.buildings.factory = true;
    state.factory.lines.produce.unlocked = true;
    state.unlocks.factory = true;
    state.player.xp += 220;
    toast('加工厂建成，已解锁果蔬产线');
    renderHUD();
    renderTab();
    questCheck();
  }

  function unlockLine(key) {
    const l = state.factory.lines[key];
    if (!l) return;
    if (l.unlocked) return toast('该产线已解锁');
    const cfg = LINES[key];
    if (levelByXp(state.player.xp) < cfg.unlock.level) return toast('需要等级' + cfg.unlock.level);
    if (state.stats.processed < cfg.unlock.orders) return toast('需要完成' + cfg.unlock.orders + '笔加工订单');
    if (!pay(cfg.unlock.cost)) return toast('解锁材料不足');
    l.unlocked = true;
    state.player.xp += 90;
    toast('已解锁' + cfg.name);
    renderHUD();
    renderTab();
    achCheck();
  }

  function startRecipe(id, qty) {
    const r = RECIPES.find(x => x.id === id);
    if (!r) return;
    if (!state.buildings.factory) return toast('请先建造加工厂');
    if (!state.factory.lines[r.line].unlocked) return toast('对应产线尚未解锁');
    const q = clamp(Number(qty) || 1, 1, 20);
    for (let i = 0; i < q; i += 1) {
      for (const [iid, need] of Object.entries(r.inputs)) if ((state.inv[iid] || 0) < need) { toast('原料不足，无法继续排单'); renderTab(); return; }
      for (const [iid, need] of Object.entries(r.inputs)) removeItem(iid, need);
      state.factory.queue.push({ id: r.id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), recipe: r.id, finish: state.world.day + r.days });
    }
    state.player.xp += q * 8;
    toast('已加入' + r.name + ' x' + q);
    renderHUD();
    renderTab();
  }

  function settleFactory() {
    if (!state.factory.queue.length) return;
    const keep = [];
    let done = 0;
    for (const o of state.factory.queue) {
      if (o.finish > state.world.day) { keep.push(o); continue; }
      const r = RECIPES.find(x => x.id === o.recipe);
      if (!r) continue;
      addItem(r.out.item, r.out.qty);
      done += 1;
      state.stats.processed += 1;
      state.player.xp += 14;
    }
    state.factory.queue = keep;
    if (done) toast('完成加工订单 ' + done + ' 笔');
  }

  function sellables() {
    return Object.entries(state.inv)
      .filter(([_, n]) => n > 0)
      .map(([id, n]) => ({ id, qty: n, meta: itemMeta(id) }))
      .filter(x => x.meta.value > 0);
  }

  function setPrice(id, p) {
    state.market.prices[id] = Math.max(1, Math.floor(p));
    toast('已设置' + itemMeta(id).name + '售价 ' + state.market.prices[id]);
    renderTab();
  }

  function directSell(id, q) {
    const have = state.inv[id] || 0;
    const n = clamp(Number(q) || 1, 1, have);
    if (!have) return toast('该物品不足');
    const gain = itemMeta(id).value * n;
    removeItem(id, n);
    state.player.coins += gain;
    state.stats.coinsEarned += gain;
    toast('出售 ' + itemMeta(id).name + ' x' + n + ' +' + gain + '金币');
    renderHUD();
    renderTab();
  }

  function runMarket(force) {
    if (!force && state.world.marketRunDay === state.world.day) return;
    const items = sellables();
    if (!items.length) {
      state.market.report = { day: state.world.day, customers: 0, sold: 0, income: 0, burst: false, detail: [] };
      state.world.marketRunDay = state.world.day;
      return;
    }

    let customers = rint(8, 18);
    let burst = false;
    if (Math.random() < 0.035) { burst = true; customers *= rint(3, 5); }

    const cap = 1500 + state.world.day * 55;
    let spent = 0;
    let sold = 0;
    let income = 0;
    const detail = [];

    for (let c = 0; c < customers; c += 1) {
      if (spent >= cap) break;
      let budget = rint(80, 280);
      const picks = rint(1, 3);
      for (let i = 0; i < picks; i += 1) {
        const list = sellables();
        if (!list.length) break;
        const it = list[rint(0, list.length - 1)];
        const ref = it.meta.value;
        const price = state.market.prices[it.id] || ref;
        const ratio = price / ref;
        const desire = clamp(1.22 - (ratio - 1) * 0.62, 0.05, 1.4);
        if (Math.random() > desire) continue;
        const byBudget = Math.max(1, Math.floor(budget / price));
        const qty = Math.min(it.qty, rint(1, Math.min(3, byBudget)));
        if (qty <= 0 || price * qty > budget) continue;
        removeItem(it.id, qty);
        budget -= price * qty;
        spent += price * qty;
        sold += qty;
        income += price * qty;
        detail.push(it.meta.name + ' x' + qty);
        if (spent >= cap) break;
      }
    }

    if (income > 0) {
      state.player.coins += income;
      state.stats.coinsEarned += income;
      state.player.xp += Math.floor(income / 100);
    }

    state.stats.marketRuns += 1;
    state.world.marketRunDay = state.world.day;
    state.market.report = { day: state.world.day, customers, sold, income, burst, detail: detail.slice(0, 20) };

    toast(income > 0 ? (burst ? '爆单日！营收 +' + income + ' 金币' : '超市营业收入 +' + income + ' 金币') : '今日超市几乎无人下单，建议调整定价');
    renderHUD();
    renderTab();
    questCheck();
    achCheck();
  }

  function questCheck() {
    let changed = false;
    while (state.quest.current < QUESTS.length) {
      const q = QUESTS[state.quest.current];
      if (!q.ok(state)) break;
      state.quest.done.push(q.id);
      state.quest.current += 1;
      (q.unlock || []).forEach(s => state.unlocks[s] = true);
      rewardGive(q.reward);
      state.player.xp += 120;
      toast('任务完成: ' + q.text);
      changed = true;
    }
    if (changed) { renderHUD(); renderTab(); syncPlayer(); }
  }

  function achCheck() {
    let changed = false;
    for (const a of ACH) {
      if (state.ach.done[a.id]) continue;
      if (!a.ok(state)) continue;
      state.ach.done[a.id] = { at: now() };
      rewardGive(a.reward);
      toast('成就达成: ' + a.name);
      changed = true;
    }
    if (changed) { renderHUD(); renderTab(); syncPlayer(); }
  }

  function unlockByQuestMirror() {
    if (state.quest.current >= 1) state.unlocks.forest = true;
    if (state.quest.current >= 2) { state.unlocks.beach = true; state.unlocks.mine = true; }
    if (state.quest.current >= 3) state.unlocks.animals = true;
    if (state.quest.current >= 5) state.unlocks.factory = true;
  }

  function dayEffects() {
    const w = WEATHER[state.world.weather];
    for (const plot of state.farm.plots) {
      if (!plot.unlocked || !plot.cropId) continue;
      if (w === WEATHER.rainy) plot.watered = true;
      if (w === WEATHER.storm && !state.farm.stormGuard && Math.random() < w.storm) { plot.damaged = true; state.stats.stormHits += 1; }
      if (Math.random() < 0.14) plot.pest = true;
      const crop = PLANT_BY_ID[plot.cropId];
      if (!crop) continue;
      const mul = (plot.watered ? 1 : 0.62) * (plot.pest ? 0.76 : 1) * (plot.damaged ? 0.55 : 1);
      plot.age += w.growth * mul;
      plot.watered = false;
    }

    const totalAnimal = Object.values(state.animals.counts).reduce((a, b) => a + b, 0);
    if (totalAnimal > 0 && state.animals.caredDay === state.world.day - 1) {
      for (const a of ANIMALS) {
        const n = state.animals.counts[a.id] || 0;
        if (!n) continue;
        addItem(a.out.item, n * a.out.qty + rint(0, n));
      }
      toast('动物产出已收集（' + totalAnimal + '只）');
    }
  }

  function nextDay() {
    state.world.day += 1;
    dayEffects();
    settleFactory();
    runMarket(false);
    spawnForest(false);
    spawnBeach(false);
    state.world.weather = state.world.tomorrow;
    state.world.tomorrow = rollWeather();
    state.player.xp += 10;
    questCheck();
    achCheck();
    renderHUD();
    renderTab();
    syncPlayer();
  }

  function gameClock() {
    const ratio = clamp(state.world.dayMs / DAY_MS, 0, 1);
    const mins = Math.floor(ratio * 1440);
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    return h + ':' + m;
  }
  function costText(cost) {
    const arr = [];
    if (cost.coin) arr.push('金币' + cost.coin);
    if (cost.jade) arr.push('绿玉' + cost.jade);
    for (const [k, v] of Object.entries(cost)) if (k !== 'coin' && k !== 'jade') arr.push(itemMeta(k).name + 'x' + v);
    return arr.join(' / ');
  }

  function renderHUD() {
    document.getElementById('dayLabel').textContent = '第' + state.world.day + '天';
    document.getElementById('weatherLabel').textContent = WEATHER[state.world.weather].label;
    document.getElementById('timeLabel').textContent = gameClock();
    document.getElementById('coinLabel').textContent = '金币 ' + Math.floor(state.player.coins);
    document.getElementById('jadeLabel').textContent = '绿玉 ' + Math.floor(state.player.jade);
    document.getElementById('sceneLabel').textContent = '场景: ' + SCENE_NAME[state.player.scene];
    document.getElementById('playerIdLabel').textContent = 'ID: ' + state.player.id;
  }

  function farmTab() {
    const cat = state.player.cat;
    const list = PLANT_BY_CAT[cat] || [];
    const selected = PLANT_BY_ID[state.player.plantId] || list[0] || PLANTS[0];
    let planted = 0;
    let mature = 0;
    state.farm.plots.forEach(p => {
      if (!p.unlocked || !p.cropId) return;
      planted += 1;
      const c = PLANT_BY_ID[p.cropId];
      if (c && p.age >= c.growDays) mature += 1;
    });
    const lc = LAND_COST[Math.max(0, state.farm.unlocked - 16)] || null;

    return `
      <div class="panel">
        <div class="row">
          <span class="badge">工具: ${TOOLS[rt.tool]}</span>
          <span class="badge">已开垦 ${state.farm.unlocked}/36</span>
          <span class="badge">成熟 ${mature}/${planted}</span>
        </div>
        <div class="row">
          <label>分类</label>
          <select id="categorySelect">
            ${Object.keys(PLANT_BY_CAT).map(c => `<option value="${c}" ${c === cat ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="row">
          <label>作物</label>
          <select id="plantSelect">
            ${list.map(p => `<option value="${p.id}" ${p.id === selected.id ? 'selected' : ''}>${p.name} (${p.growDays}天)</option>`).join('')}
          </select>
        </div>
        <div class="item">
          <div>${selected.name} | ${selected.category} | 成熟${selected.growDays}天</div>
          <div>种子库存: ${seedCount(selected.id)} | 单株参考: ${selected.baseSell}金币 | 产量基础: ${selected.baseYield}</div>
          <div class="row">
            <button data-action="buy-seed" data-id="${selected.id}">购买种子包 (${selected.seedCurrency === 'jade' ? selected.seedPackPrice + '绿玉' : selected.seedPackPrice + '金币'})</button>
            <button data-action="sell-one-crop" data-id="crop_${selected.id.replace('plant_', '')}">卖1份该作物</button>
          </div>
        </div>
        <div class="row">
          <button data-action="unlock-land">开垦1块土地 ${lc ? '(' + costText(lc) + ')' : ''}</button>
          <button data-action="build-guard">建造防护设施</button>
        </div>
      </div>
    `;
  }

  function animalsTab() {
    const total = Object.values(state.animals.counts).reduce((a, b) => a + b, 0);
    const shelters = Object.entries(SHELTERS).map(([id, c]) => `
      <div class="item">
        <div>${c.name} ${state.animals.shelters[id] ? '✅' : '❌'}</div>
        <div>建造需求: ${costText(c.cost)}</div>
        <button data-action="build-shelter" data-id="${id}">建造</button>
      </div>
    `).join('');

    const rows = ANIMALS.map(a => `
      <div class="item">
        <div>${a.name} | 棚舍: ${SHELTERS[a.shelter].name}</div>
        <div>价格: ${a.coin ? a.coin + '金币 ' : ''}${a.jade ? a.jade + '绿玉' : ''}</div>
        <div>拥有: ${state.animals.counts[a.id] || 0} | 每日产出: ${itemMeta(a.out.item).name} x${a.out.qty}</div>
        <button data-action="buy-animal" data-id="${a.id}">购买</button>
      </div>
    `).join('');

    return `
      <div class="panel">
        <div class="row">
          <span class="badge">养殖系统 ${state.unlocks.animals ? '已解锁' : '未解锁(主线推进)'}</span>
          <span class="badge">总动物数 ${total}</span>
        </div>
        <div class="row"><button data-action="care-animals">一键照料全部动物</button></div>
      </div>
      <div class="panel"><div>棚舍建造</div><div class="list">${shelters}</div></div>
      <div class="panel"><div>动物购买</div><div class="list">${rows}</div></div>
    `;
  }

  function factoryTab() {
    const ropts = RECIPES.map(r => `<option value="${r.id}" ${r.id === state.player.recipeId ? 'selected' : ''}>${r.name} [${LINES[r.line].name}]</option>`).join('');
    const sr = RECIPES.find(x => x.id === state.player.recipeId) || RECIPES[0];
    const inTxt = Object.entries(sr.inputs).map(([id, q]) => itemMeta(id).name + 'x' + q).join(' + ');
    const lineRows = Object.entries(LINES).map(([k, cfg]) => {
      const u = state.factory.lines[k].unlocked;
      const okL = levelByXp(state.player.xp) >= cfg.unlock.level;
      const okO = state.stats.processed >= cfg.unlock.orders;
      return `
        <div class="item">
          <div>${cfg.name} ${u ? '✅' : '❌'}</div>
          <div>解锁条件: 等级${cfg.unlock.level} / 加工订单${cfg.unlock.orders}</div>
          <div>当前: 等级${levelByXp(state.player.xp)} (${okL ? '达标' : '未达标'})，订单${state.stats.processed} (${okO ? '达标' : '未达标'})</div>
          <div>成本: ${costText(cfg.unlock.cost)}</div>
          <button data-action="unlock-line" data-id="${k}">解锁产线</button>
        </div>
      `;
    }).join('');

    const qRows = state.factory.queue.length ? state.factory.queue.map(q => {
      const r = RECIPES.find(x => x.id === q.recipe);
      return `<div class="item">${r ? r.name : q.recipe} -> 第${q.finish}天完成</div>`;
    }).join('') : '<div class="item">暂无加工排队</div>';

    return `
      <div class="panel">
        <div class="row">
          <span class="badge">加工厂 ${state.buildings.factory ? '已建成' : '未建成'}</span>
          <span class="badge">等级 ${levelByXp(state.player.xp)}</span>
        </div>
        <div class="row"><button data-action="build-factory">建造加工厂</button></div>
      </div>
      <div class="panel"><div>产线解锁</div><div class="list">${lineRows}</div></div>
      <div class="panel">
        <div class="row"><label>配方</label><select id="recipeSelect">${ropts}</select></div>
        <div class="item">原料: ${inTxt} | 产出: ${itemMeta(sr.out.item).name}x${sr.out.qty} | 用时: ${sr.days}天</div>
        <div class="row"><input id="recipeQty" type="number" min="1" max="20" value="1" /><button data-action="start-recipe">开始加工</button></div>
      </div>
      <div class="panel"><div>加工队列</div><div class="list">${qRows}</div></div>
    `;
  }

  function marketTab() {
    const list = sellables().slice(0, 24);
    const rows = list.length ? list.map(it => {
      const p = state.market.prices[it.id] || it.meta.value;
      const rate = Math.round((p / it.meta.value) * 100);
      return `
        <div class="item">
          <div>${it.meta.name} 库存:${it.qty}</div>
          <div>市场参考:${it.meta.value} | 当前定价:${p} (${rate}%)</div>
          <div class="row">
            <input type="number" min="1" value="${p}" id="price_${it.id}" />
            <button data-action="set-price" data-id="${it.id}">设置价格</button>
            <button data-action="sell-now" data-id="${it.id}">直接卖1份</button>
          </div>
        </div>
      `;
    }).join('') : '<div class="item">当前没有可出售库存，请先生产或采集。</div>';

    const rp = state.market.report ? `
      <div class="item">
        <div>第${state.market.report.day}天营业报告 ${state.market.report.burst ? '【爆单】' : ''}</div>
        <div>顾客: ${state.market.report.customers} | 销量: ${state.market.report.sold} | 收入: ${state.market.report.income}</div>
        <div>${state.market.report.detail.slice(0, 8).join('、') || '无成交详情'}</div>
      </div>
    ` : '<div class="item">暂无营业记录</div>';

    return `
      <div class="panel">
        <div class="row"><span class="badge">可手动营业结算</span><span class="badge">爆单概率约3.5%</span></div>
        <div class="row"><button data-action="run-market">今日立即营业结算</button></div>
      </div>
      <div class="panel">${rp}</div>
      <div class="panel"><div>商品定价（参考线建议100%-130%）</div><div class="list">${rows}</div></div>
    `;
  }

  function exploreTab() {
    const rod = RODS[state.fish.rod];
    const fishCnt = Object.keys(state.stats.fishBook).length;
    return `
      <div class="panel">
        <div class="row">
          <button data-action="go" data-scene="farm">去农场</button>
          <button data-action="go" data-scene="forest">去森林</button>
          <button data-action="go" data-scene="beach">去海边</button>
          <button data-action="go" data-scene="mine">去矿区</button>
          <button data-action="go" data-scene="supermarket">去超市</button>
        </div>
      </div>
      <div class="panel">
        <div>海边钓鱼</div>
        <div class="row"><span class="badge">鱼竿: ${rod.name}</span><span class="badge">鱼图鉴 ${fishCnt}/${FISH.length}</span></div>
        <div class="row"><button data-action="rod-up">升级鱼竿</button><button data-action="fish-once">钓一次</button></div>
        <div class="item">浅滩采集点: ${state.explore.beachNodes.length}（随机刷新）</div>
      </div>
      <div class="panel">
        <div>森林采集</div>
        <div class="row"><button data-action="fmode" data-mode="capture">捕捉模式</button><button data-action="fmode" data-mode="sell">售卖模式</button><button data-action="fmode" data-mode="hunt">狩猎模式</button></div>
        <div class="item">当前模式: ${state.explore.forestMode} | 野菜蘑菇点: ${state.explore.forestNodes.length} | 动物点: ${state.explore.forestAnimals.length}</div>
      </div>
      <div class="panel">
        <div>矿区</div>
        <div class="row"><button data-action="mine-step" data-step="-1">矿层 -</button><span class="badge">当前矿层 ${state.explore.mineLevel}</span><button data-action="mine-step" data-step="1">矿层 +</button><button data-action="mine-once">采矿一次</button></div>
      </div>
    `;
  }
  function taskTab() {
    const cur = QUESTS[state.quest.current];
    const done = state.quest.done.map(id => QUESTS.find(q => q.id === id)).filter(Boolean).map(q => `<div class="item">✅ ${q.text}</div>`).join('');
    return `
      <div class="panel">
        <div class="item">明日天气预报: <b>${WEATHER[state.world.tomorrow].label}</b></div>
        <div class="item">游戏内1天=现实10分钟；雨天自动浇水；暴风雨可能损坏未防护作物。</div>
      </div>
      <div class="panel"><div>主线任务</div>${cur ? `<div class="item">进行中: ${cur.text}</div>` : '<div class="item">主线已全部完成</div>'}</div>
      <div class="panel"><div>已完成任务</div><div class="list">${done || '<div class="item">暂无</div>'}</div></div>
    `;
  }

  function achTab() {
    const rows = ACH.map(a => {
      const d = !!state.ach.done[a.id];
      const rw = `${a.reward.coin ? '金币' + a.reward.coin + ' ' : ''}${a.reward.jade ? '绿玉' + a.reward.jade : ''}`.trim();
      return `<div class="item"><div>${d ? '✅' : '⬜'} ${a.name}</div><div>${a.desc}</div><div>奖励: ${rw || '无'}</div></div>`;
    }).join('');
    return `<div class="panel"><div class="list">${rows}</div></div>`;
  }

  function settingsTab() {
    const slots = loadSlots();
    const slotRows = slots.map((s, i) => `
      <div class="item">
        <div>存档位${i + 1}: ${s ? '第' + s.day + '天 / ' + s.at : '空'}</div>
        <div class="row">
          <button data-action="save-slot" data-slot="${i}">保存</button>
          <button data-action="load-slot" data-slot="${i}">读取</button>
          <button data-action="clear-slot" data-slot="${i}">清空</button>
        </div>
      </div>
    `).join('');

    const noticeRows = state.notices.slice(-8).reverse().map(n => `<div class="item">${n.time} - ${n.text}</div>`).join('');

    return `
      <div class="panel">
        <div class="item">玩家ID: ${state.player.id}</div>
        <div class="row"><label>摇杆灵敏度</label><input id="sensRange" type="range" min="0.6" max="1.8" step="0.1" value="${state.player.sensitivity}" /><span>${state.player.sensitivity.toFixed(1)}</span></div>
      </div>
      <div class="panel"><div>手动存档（最多3个）</div><div class="list">${slotRows}</div></div>
      <div class="panel"><div>收币通知</div><div class="list">${noticeRows || '<div class="item">暂无通知</div>'}</div></div>
      <div class="panel"><button data-action="reset">重置为新游戏</button></div>
    `;
  }

  function backpackModal() {
    const rows = Object.entries(state.inv).sort((a, b) => b[1] - a[1]).map(([id, q]) => `<div class="item">${itemMeta(id).name} x${q} <span class="badge">参考${itemMeta(id).value}</span></div>`).join('');
    return `<h3>背包物品</h3><div class="list" style="max-height:300px;overflow:auto;">${rows || '<div class="item">背包空空如也</div>'}</div><div class="row"><button id="closeModalBtn">关闭</button></div>`;
  }

  function renderTab() {
    unlockByQuestMirror();
    let html = '';
    if (rt.tab === 'farm') html = farmTab();
    if (rt.tab === 'animals') html = animalsTab();
    if (rt.tab === 'factory') html = factoryTab();
    if (rt.tab === 'market') html = marketTab();
    if (rt.tab === 'explore') html = exploreTab();
    if (rt.tab === 'tasks') html = taskTab();
    if (rt.tab === 'achieve') html = achTab();
    if (rt.tab === 'settings') html = settingsTab();
    tabContent.innerHTML = html;
  }

  function tabClick(e) {
    const b = e.target.closest('button[data-action]');
    if (!b) return;
    const a = b.dataset.action;

    if (a === 'buy-seed') buySeeds(b.dataset.id);
    if (a === 'sell-one-crop') directSell(b.dataset.id, 1);
    if (a === 'unlock-land') unlockLand();
    if (a === 'build-guard') buildGuard();
    if (a === 'build-shelter') buildShelter(b.dataset.id);
    if (a === 'buy-animal') buyAnimal(b.dataset.id);
    if (a === 'care-animals') careAnimals();
    if (a === 'build-factory') buildFactory();
    if (a === 'unlock-line') unlockLine(b.dataset.id);
    if (a === 'run-market') runMarket(true);
    if (a === 'set-price') {
      const id = b.dataset.id;
      const ip = document.getElementById('price_' + id);
      setPrice(id, Number(ip ? ip.value : 1));
    }
    if (a === 'sell-now') directSell(b.dataset.id, 1);
    if (a === 'go') sceneSet(b.dataset.scene);
    if (a === 'rod-up') rodUpgrade();
    if (a === 'fish-once') fishOnce();
    if (a === 'fmode') { state.explore.forestMode = b.dataset.mode; toast('森林模式: ' + b.dataset.mode); renderTab(); }
    if (a === 'mine-step') setMineLv(state.explore.mineLevel + Number(b.dataset.step || 0));
    if (a === 'mine-once') mineOnce();

    if (a === 'start-recipe') {
      const id = document.getElementById('recipeSelect')?.value || state.player.recipeId;
      const qty = Number(document.getElementById('recipeQty')?.value || 1);
      startRecipe(id, qty);
    }

    if (a === 'save-slot') saveSlot(Number(b.dataset.slot));
    if (a === 'load-slot') loadSlot(Number(b.dataset.slot));
    if (a === 'clear-slot') {
      const s = loadSlots();
      s[Number(b.dataset.slot)] = null;
      saveSlots(s);
      toast('已清空存档位');
      renderTab();
    }

    if (a === 'reset') {
      modalOpen(`<h3>确认重置</h3><p>将清除当前游戏进度（不影响后台记录）。</p><div class="row"><button id="okReset">确认重置</button><button id="noReset">取消</button></div>`);
      document.getElementById('okReset').onclick = () => {
        state = initState();
        spawnForest(true);
        spawnBeach(true);
        renderHUD();
        renderTab();
        modalClose();
        toast('已重置新游戏');
        syncPlayer();
      };
      document.getElementById('noReset').onclick = modalClose;
    }
  }

  function tabChange(e) {
    const t = e.target;
    if (t.id === 'categorySelect') {
      state.player.cat = t.value;
      const f = PLANT_BY_CAT[t.value]?.[0];
      if (f) state.player.plantId = f.id;
      renderTab();
    }
    if (t.id === 'plantSelect') { state.player.plantId = t.value; renderTab(); }
    if (t.id === 'recipeSelect') { state.player.recipeId = t.value; renderTab(); }
    if (t.id === 'sensRange') { state.player.sensitivity = Number(t.value); renderTab(); }
  }

  function plotHit(x, y) {
    const sx = 42, sy = 88, size = 46, gap = 4;
    for (let r = 0; r < 6; r += 1) for (let c = 0; c < 6; c += 1) {
      const px = sx + c * (size + gap);
      const py = sy + r * (size + gap);
      if (x >= px && x <= px + size && y >= py && y <= py + size) return r * 6 + c;
    }
    return -1;
  }

  function pos(evt) {
    const r = canvas.getBoundingClientRect();
    return { x: (evt.clientX - r.left) * (canvas.width / r.width), y: (evt.clientY - r.top) * (canvas.height / r.height) };
  }

  function near(nodes, x, y, d) { return nodes.find(n => Math.hypot(n.x - x, n.y - y) <= d); }

  function onPlotTap(i, x, y) {
    const t = TOOLS[rt.tool];
    let ok = false;
    if (t === '播种') ok = tryPlant(i, state.player.plantId);
    if (t === '浇水') ok = tryWater(i);
    if (t === '施肥') ok = tryFert(i);
    if (t === '除虫') ok = tryPest(i);
    if (t === '收获') ok = !!tryHarvest(i);
    if (ok) {
      fx.spawn(x, y - 8, t, '#fff6a8');
      renderHUD();
      renderTab();
      questCheck();
      achCheck();
    }
  }
  function canvasTap(e) {
    const p = pos(e);
    const x = p.x, y = p.y;

    if (state.player.scene === 'farm') {
      const i = plotHit(x, y);
      if (i >= 0) { onPlotTap(i, x, y); return; }
      if (x > 330 && y > 70 && y < 110) sceneSet('supermarket');
      if (x > 330 && y > 130 && y < 170) sceneSet('forest');
      if (x > 330 && y > 190 && y < 230) sceneSet('beach');
      return;
    }

    if (state.player.scene === 'beach') {
      const n = near(state.explore.beachNodes, x, y, 18);
      if (n) { collectBeach(n.id); return; }
      if (x > 300 && y > 70 && y < 110) sceneSet('farm');
      if (x > 300 && y > 130 && y < 170) sceneSet('forest');
      if (x > 145 && x < 260 && y > 390 && y < 470) fishOnce();
      return;
    }

    if (state.player.scene === 'forest') {
      const f = near(state.explore.forestNodes, x, y, 16);
      if (f) { collectForest(f.id); return; }
      const a = near(state.explore.forestAnimals, x, y, 18);
      if (a) { interactForestAnimal(a.id); return; }
      if (x > 300 && y > 70 && y < 110) sceneSet('farm');
      if (x > 300 && y > 130 && y < 170) sceneSet('mine');
      if (x > 300 && y > 190 && y < 230) sceneSet('beach');
      return;
    }

    if (state.player.scene === 'mine') {
      if (x > 150 && x < 240 && y > 360 && y < 460) mineOnce();
      if (x > 20 && x < 70 && y > 375 && y < 430) setMineLv(state.explore.mineLevel - 1);
      if (x > 310 && x < 360 && y > 375 && y < 430) setMineLv(state.explore.mineLevel + 1);
      if (x > 305 && y > 70 && y < 110) sceneSet('forest');
      return;
    }

    if (state.player.scene === 'supermarket') {
      if (x > 150 && x < 250 && y > 360 && y < 460) runMarket(true);
      if (x > 305 && y > 70 && y < 110) sceneSet('farm');
    }
  }

  function drawButtons(btns) {
    for (const b of btns) {
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(330, b.y, 52, 32);
      ctx.strokeStyle = '#345';
      ctx.strokeRect(330, b.y, 52, 32);
      ctx.fillStyle = '#223';
      ctx.font = '12px sans-serif';
      ctx.fillText(b.text, 340, b.y + 20);
    }
  }

  function drawFarm() {
    ctx.fillStyle = '#98d87d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#7bc96b';
    ctx.fillRect(0, 68, canvas.width, canvas.height - 68);

    const sx = 42, sy = 88, size = 46, gap = 4;
    for (let r = 0; r < 6; r += 1) for (let c = 0; c < 6; c += 1) {
      const i = r * 6 + c;
      const p = state.farm.plots[i];
      const x = sx + c * (size + gap);
      const y = sy + r * (size + gap);
      ctx.strokeStyle = '#577338';
      ctx.lineWidth = 2;
      ctx.fillStyle = p.unlocked ? '#c79d61' : '#838383';
      ctx.fillRect(x, y, size, size);
      ctx.strokeRect(x, y, size, size);

      if (!p.unlocked) { ctx.fillStyle = '#fff'; ctx.font = '14px sans-serif'; ctx.fillText('🔒', x + 14, y + 30); continue; }
      if (!p.cropId) continue;
      const crop = PLANT_BY_ID[p.cropId];
      if (!crop) continue;
      const t = clamp(p.age / crop.growDays, 0, 1);
      ctx.fillStyle = t >= 1 ? '#ffd44d' : '#5be26f';
      ctx.beginPath();
      ctx.arc(x + size / 2, y + size / 2, 7 + t * 10, 0, Math.PI * 2);
      ctx.fill();
      if (p.pest) { ctx.fillStyle = '#ff6363'; ctx.beginPath(); ctx.arc(x + size - 8, y + 8, 4, 0, Math.PI * 2); ctx.fill(); }
      if (p.damaged) {
        ctx.strokeStyle = '#221';
        ctx.beginPath();
        ctx.moveTo(x + 8, y + 8); ctx.lineTo(x + size - 8, y + size - 8);
        ctx.moveTo(x + size - 8, y + 8); ctx.lineTo(x + 8, y + size - 8);
        ctx.stroke();
      }
    }

    drawButtons([{ y: 70, text: '超市' }, { y: 130, text: '森林' }, { y: 190, text: '海边' }]);
  }

  function drawForest() {
    ctx.fillStyle = '#82cb6f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 25; i += 1) {
      const x = (i * 37) % canvas.width;
      const y = 70 + ((i * 71) % 420);
      ctx.fillStyle = '#4b8f4c';
      ctx.beginPath();
      ctx.arc(x, y, 18, 0, Math.PI * 2);
      ctx.fill();
    }
    state.explore.forestNodes.forEach(n => { ctx.fillStyle = '#e8f6b2'; ctx.beginPath(); ctx.arc(n.x, n.y, 8, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#465'; ctx.stroke(); });
    state.explore.forestAnimals.forEach(n => { ctx.fillStyle = '#ffb36b'; ctx.beginPath(); ctx.arc(n.x, n.y, 10, 0, Math.PI * 2); ctx.fill(); });
    drawButtons([{ y: 70, text: '农场' }, { y: 130, text: '矿区' }, { y: 190, text: '海边' }]);
    ctx.fillStyle = '#153';
    ctx.font = '13px sans-serif';
    ctx.fillText('模式: ' + state.explore.forestMode, 12, 30);
  }

  function drawBeach() {
    ctx.fillStyle = '#9fd5ff';
    ctx.fillRect(0, 0, canvas.width, 260);
    ctx.fillStyle = '#f6e1a5';
    ctx.fillRect(0, 260, canvas.width, canvas.height - 260);
    ctx.fillStyle = '#65b7ff';
    for (let i = 0; i < 8; i += 1) ctx.fillRect(i * 54, 245 + (i % 2) * 8, 44, 10);
    state.explore.beachNodes.forEach(n => { ctx.fillStyle = '#ffe6cc'; ctx.beginPath(); ctx.arc(n.x, n.y, 8, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#795548'; ctx.stroke(); });
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillRect(145, 390, 110, 80);
    ctx.fillStyle = '#114';
    ctx.font = '14px sans-serif';
    ctx.fillText('钓鱼点', 177, 434);
    drawButtons([{ y: 70, text: '农场' }, { y: 130, text: '森林' }]);
  }

  function drawMine() {
    ctx.fillStyle = '#4e5a63';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#77838e';
    for (let i = 0; i < 30; i += 1) ctx.fillRect((i * 49) % canvas.width, 80 + ((i * 63) % 420), 16, 10);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(150, 360, 90, 100);
    ctx.fillStyle = '#222';
    ctx.font = '14px sans-serif';
    ctx.fillText('采矿', 180, 414);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(20, 375, 48, 50);
    ctx.fillRect(312, 375, 48, 50);
    ctx.fillStyle = '#223';
    ctx.fillText('-', 40, 406);
    ctx.fillText('+', 332, 406);
    ctx.fillStyle = '#fff';
    ctx.fillText('矿层 ' + state.explore.mineLevel, 156, 340);
    drawButtons([{ y: 70, text: '森林' }]);
  }

  function updateCrowd(dt) {
    if (!state.market.crowd.length) {
      state.market.crowd = Array.from({ length: 12 }).map(() => ({ x: rint(60, 330), y: rint(130, 430), vx: (Math.random() - 0.5) * 18, vy: (Math.random() - 0.5) * 18 }));
    }
    state.market.crowd.forEach(c => {
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      if (c.x < 40 || c.x > 350) c.vx *= -1;
      if (c.y < 120 || c.y > 460) c.vy *= -1;
    });
  }

  function drawMarket(dt) {
    ctx.fillStyle = '#f9f2dc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#d7c8a1';
    ctx.fillRect(36, 112, 88, 210);
    ctx.fillRect(150, 112, 88, 210);
    ctx.fillRect(264, 112, 88, 210);
    ctx.fillStyle = '#fff';
    ctx.fillRect(150, 360, 100, 100);
    ctx.fillStyle = '#111';
    ctx.font = '14px sans-serif';
    ctx.fillText('收银台', 176, 414);
    updateCrowd(dt);
    state.market.crowd.forEach(c => { ctx.fillStyle = '#ff8877'; ctx.beginPath(); ctx.arc(c.x, c.y, 8, 0, Math.PI * 2); ctx.fill(); });
    drawButtons([{ y: 70, text: '农场' }]);
  }

  function drawPlayer() {
    ctx.fillStyle = '#2a3fef';
    ctx.beginPath();
    ctx.arc(state.player.x, state.player.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(state.player.x - 5, state.player.y + 8, 10, 8);
  }

  function draw(dt) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (state.player.scene === 'farm') drawFarm();
    if (state.player.scene === 'forest') drawForest();
    if (state.player.scene === 'beach') drawBeach();
    if (state.player.scene === 'mine') drawMine();
    if (state.player.scene === 'supermarket') drawMarket(dt);
    drawPlayer();
    fx.draw(ctx);
  }

  function speed() {
    const base = 85;
    const w = WEATHER[state.world.weather].speed;
    const horse = (state.animals.counts.horse || 0) > 0 ? 1.15 : 1;
    return base * w * horse * state.player.sensitivity;
  }

  function updatePlayer(dt) {
    state.player.x += rt.mx * speed() * dt;
    state.player.y += rt.my * speed() * dt;
    state.player.x = clamp(state.player.x, 14, canvas.width - 14);
    state.player.y = clamp(state.player.y, 72, canvas.height - 14);
  }

  function loop(ts) {
    if (!rt.lastTs) rt.lastTs = ts;
    const dt = clamp((ts - rt.lastTs) / 1000, 0, 0.08);
    rt.lastTs = ts;

    const nowTs = Date.now();
    const dm = Math.max(0, nowTs - state.world.lastTick);
    state.world.lastTick = nowTs;
    state.world.dayMs += dm;
    while (state.world.dayMs >= DAY_MS) {
      state.world.dayMs -= DAY_MS;
      nextDay();
    }

    updatePlayer(dt);
    fx.update(dt);
    draw(dt);
    if (ts % 600 < 18) renderHUD();
    requestAnimationFrame(loop);
  }

  function initJoy() {
    const joy = document.getElementById('joystick');
    const stick = document.getElementById('joystickStick');
    const max = 34;

    function setVec(dx, dy) {
      const d = Math.hypot(dx, dy);
      const k = d > max ? max / d : 1;
      const x = dx * k;
      const y = dy * k;
      stick.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
      rt.mx = clamp(x / max, -1, 1);
      rt.my = clamp(y / max, -1, 1);
    }

    function reset() {
      rt.mx = 0;
      rt.my = 0;
      stick.style.transform = 'translate(0px, 0px)';
      rt.pointerId = null;
    }

    joy.addEventListener('pointerdown', e => {
      e.preventDefault();
      rt.pointerId = e.pointerId;
      const r = joy.getBoundingClientRect();
      setVec(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      joy.setPointerCapture(e.pointerId);
    });

    joy.addEventListener('pointermove', e => {
      if (rt.pointerId !== e.pointerId) return;
      const r = joy.getBoundingClientRect();
      setVec(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
    });

    joy.addEventListener('pointerup', e => { if (rt.pointerId === e.pointerId) reset(); });
    joy.addEventListener('pointercancel', reset);
  }

  function bind() {
    canvas.addEventListener('pointerdown', canvasTap);

    document.getElementById('btnWaterAll').addEventListener('click', () => allOp('water'));
    document.getElementById('btnFertilizeAll').addEventListener('click', () => allOp('fert'));
    document.getElementById('btnPestAll').addEventListener('click', () => allOp('pest'));
    document.getElementById('btnPlantAll').addEventListener('click', () => allOp('plant'));
    document.getElementById('btnHarvestAll').addEventListener('click', () => allOp('harvest'));

    document.getElementById('btnInteract').addEventListener('click', () => {
      if (state.player.scene === 'beach') fishOnce();
      else if (state.player.scene === 'mine') mineOnce();
      else if (state.player.scene === 'supermarket') runMarket(true);
      else toast('点击地块/采集点进行交互');
    });

    document.getElementById('btnBackpack').addEventListener('click', () => {
      modalOpen(backpackModal());
      const b = document.getElementById('closeModalBtn');
      if (b) b.onclick = modalClose;
    });

    document.getElementById('btnTool').addEventListener('click', () => { rt.tool = (rt.tool + 1) % TOOLS.length; toast('工具切换: ' + TOOLS[rt.tool]); renderTab(); });
    document.getElementById('btnTravel').addEventListener('click', sceneNext);
    document.getElementById('btnSave').addEventListener('click', () => { saveAuto(); toast('已手动快速存档'); });
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      if (!cloudReady || !authUser) return;
      await requireSb().auth.signOut();
      window.location.reload();
    });

    document.getElementById('copyIdBtn').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(state.player.id); toast('玩家ID已复制'); }
      catch (_) { toast('玩家ID: ' + state.player.id); }
    });

    document.querySelectorAll('.tab-buttons button').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.tab-buttons button').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        rt.tab = b.dataset.tab;
        renderTab();
      });
    });

    tabContent.addEventListener('click', tabClick);
    tabContent.addEventListener('change', tabChange);
  }

  function resumeAsk() {
    const a = loadAuto();
    if (!a || !a.state) return;
    modalOpen(`<h3>检测到历史存档</h3><p>保存时间: ${a.at}</p><p>是否继续上次游戏？</p><div class="row"><button id="resumeYes">继续</button><button id="resumeNo">新开</button></div>`);
    document.getElementById('resumeYes').onclick = () => { restore(a.state); modalClose(); toast('已恢复上次存档'); };
    document.getElementById('resumeNo').onclick = modalClose;
  }

  function authGate(show) {
    const gate = document.getElementById('authGate');
    if (!gate) return;
    gate.style.display = show ? 'flex' : 'none';
  }

  function setAuthMsg(text, ok) {
    const el = document.getElementById('authMsg');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = ok ? '#1f9e61' : '#c0392b';
  }

  async function getAuthorizedUserFromSession() {
    const client = requireSb();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    const user = data?.session?.user || null;
    if (!user) return null;
    const email = String(user.email || '').toLowerCase();
    if (PLAYER_EMAIL && email !== PLAYER_EMAIL) {
      await client.auth.signOut();
      throw new Error('当前邮箱不是授权玩家邮箱');
    }
    return user;
  }

  async function waitForPlayerAuth() {
    const client = requireSb();
    const emailInput = document.getElementById('authEmail');
    const sendBtn = document.getElementById('authSendBtn');
    const refreshBtn = document.getElementById('authRefreshBtn');
    if (emailInput) emailInput.value = PLAYER_EMAIL;

    authGate(true);
    setAuthMsg('请使用玩家邮箱登录', false);

    const sendAction = async () => {
      const email = String((emailInput?.value || PLAYER_EMAIL || '').trim()).toLowerCase();
      if (!email) {
        setAuthMsg('玩家邮箱未配置', false);
        return;
      }
      if (PLAYER_EMAIL && email !== PLAYER_EMAIL) {
        setAuthMsg('只允许授权玩家邮箱登录', false);
        return;
      }
      const { error } = await client.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: window.location.href }
      });
      if (error) {
        setAuthMsg('发送失败: ' + error.message, false);
        return;
      }
      setAuthMsg('登录链接已发送，请去邮箱点击后回来点“刷新状态”', true);
    };

    if (sendBtn && !sendBtn.dataset.bound) {
      sendBtn.dataset.bound = '1';
      sendBtn.addEventListener('click', sendAction);
    }

    return await new Promise((resolve, reject) => {
      let settled = false;
      const done = (user) => {
        if (settled) return;
        settled = true;
        authGate(false);
        resolve(user);
      };

      const refreshAction = async () => {
        try {
          const user = await getAuthorizedUserFromSession();
          if (!user) {
            setAuthMsg('尚未检测到登录会话', false);
            return;
          }
          done(user);
        } catch (err) {
          setAuthMsg(String(err.message || err), false);
        }
      };

      if (refreshBtn && !refreshBtn.dataset.bound) {
        refreshBtn.dataset.bound = '1';
        refreshBtn.addEventListener('click', refreshAction);
      }

      client.auth.onAuthStateChange(async () => {
        try {
          const user = await getAuthorizedUserFromSession();
          if (user) done(user);
        } catch (err) {
          setAuthMsg(String(err.message || err), false);
        }
      });

      getAuthorizedUserFromSession().then((user) => {
        if (user) done(user);
      }).catch((err) => {
        setAuthMsg(String(err.message || err), false);
      });
    });
  }

  async function prepareCloud() {
    requireSb();
    const user = await waitForPlayerAuth();
    authUser = user;
    forcedPlayerId = buildPlayerIdFromAuth(user.id);
    state.player.id = forcedPlayerId;
    cloudReady = true;
    await ensureCloudPlayerRow();
    await cloudLoadSaves();
  }

  function ensureNodes() {
    if (!state.explore.forestNodes.length && !state.explore.forestAnimals.length) spawnForest(true);
    if (!state.explore.beachNodes.length) spawnBeach(true);
  }

  function timers() {
    clearInterval(rt.saveTimer);
    clearInterval(rt.grantTimer);
    rt.saveTimer = setInterval(() => { saveAuto(); syncPlayer(); }, SAVE_MS);
    rt.grantTimer = setInterval(checkGrants, REAL_GRANT_MS);
  }

  function startGame() {
    ensureNodes();
    bind();
    initJoy();
    renderHUD();
    renderTab();
    syncPlayer();
    checkGrants();
    resumeAsk();
    timers();
    requestAnimationFrame(loop);
  }

  async function init() {
    try {
      await prepareCloud();
      startGame();
    } catch (err) {
      authGate(true);
      setAuthMsg(String(err.message || err), false);
    }
  }

  init();
})();
