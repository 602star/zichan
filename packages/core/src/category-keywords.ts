/**
 * Built-in high-frequency category keywords and matching helpers.
 * Every key in `BUILT_IN_CATEGORY_KEYWORDS` must match an ID in `SYSTEM_CATEGORY_CATALOG`.
 * Custom keywords live in `Category.note` (synced without schema changes)
 * and take precedence over built-in defaults.
 */

export const BUILT_IN_CATEGORY_KEYWORDS: Record<string, readonly string[]> = {
  // 食品餐饮
  groceries: ['买菜', '蔬菜', '青菜', '白菜', '土豆', '番茄', '西红柿', '黄瓜', '葱姜蒜', '猪肉', '牛肉', '羊肉', '鸡肉', '排骨', '鱼', '虾', '海鲜', '鸡蛋', '豆腐', '豆制品', '火腿肠', '培根', '菜市场', '生鲜'],
  takeaway: ['外卖', '美团外卖', '饿了么', '京东外卖', '点餐', '外送'],
  food: ['堂食', '吃饭', '快餐', '麦当劳', '肯德基', 'KFC', '必胜客', '海底捞', '沙县', '拉面', '兰州拉面', '米线', '麻辣烫', '火锅', '烧烤', '盖浇饭', '煲仔饭', '饺子', '馄饨', '包子铺'],
  coffee_drinks: ['咖啡', '奶茶', '瑞幸', '星巴克', '库迪', 'Manner', '喜茶', '霸王茶姬', '蜜雪冰城', '古茗', '茶百道', '一点点', '沪上阿姨', '奈雪', '拿铁', '美式', '生椰拿铁', '果茶', '柠檬茶'],
  snacks_fruit: ['零食', '水果', '苹果', '香蕉', '橙子', '橘子', '葡萄', '西瓜', '草莓', '蓝莓', '车厘子', '芒果', '榴莲', '薯片', '饼干', '辣条', '瓜子', '花生', '坚果', '牛肉干', '猪肉脯', '鸭脖', '凤爪', '海苔', '糖果', '口香糖', '巧克力', '果冻', '冰淇淋', '雪糕'],
  dining_out: ['聚餐', '请客', '宴请', '团建', '聚会', '酒局', '饭局'],
  breakfast: ['早餐', '早饭', '豆浆', '油条', '包子', '煎饼', '肠粉', '粥', '烧麦'],
  lunch_work_meal: ['工作餐', '午餐', '午饭', '盒饭', '便当', '快餐盒饭'],
  dinner: ['晚餐', '晚饭'],
  canteen: ['食堂', '饭卡', '校园卡充值', '餐卡'],
  late_night_snack: ['夜宵', '宵夜', '烤串', '小龙虾', '大排档'],
  alcohol_drinks: ['酒水', '饮料', '矿泉水', '纯净水', '农夫山泉', '怡宝', '苏打水', '可乐', '雪碧', '汽水', '果汁', '椰汁', '王老吉', '红牛', '脉动', '元气森林', '东方树叶', '牛奶', '纯牛奶', '酸奶', '豆奶', '啤酒', '白酒', '红酒', '洋酒', '茶叶'],
  bakery_dessert: ['烘焙', '甜品', '面包', '吐司', '蛋糕', '蛋挞', '泡芙', '曲奇', '麻薯', '可颂', '甜甜圈', '提拉米苏', '好利来', '鲍师傅'],
  seasoning_grain_oil: ['粮油', '调味', '调料', '大米', '面粉', '面条', '挂面', '食用油', '花生油', '菜籽油', '橄榄油', '酱油', '生抽', '老抽', '醋', '蚝油', '料酒', '食盐', '白糖', '冰糖', '鸡精', '辣椒油', '老干妈', '豆瓣酱', '火锅底料', '咖喱', '方便面', '泡面', '螺蛳粉', '自热锅', '燕麦', '麦片'],
  fresh_delivery: ['叮咚', '叮咚买菜', '朴朴', '朴朴超市', '小象超市', '美团买菜', '多多买菜', '美团优选', '盒马鲜生'],
  prepared_food: ['预制菜', '半成品', '速冻水饺', '速冻汤圆', '手抓饼', '鸡排', '牛排半成品'],
  kids_food: ['辅食', '婴儿米粉', '果泥', '儿童零食', '溶豆'],

  // 交通出行
  transport: ['公交', '地铁', '轻轨', '城际', '刷卡', '乘车码', '交通卡', '羊城通', '一卡通'],
  taxi_ride: ['打车', '网约车', '滴滴', '高德打车', '曹操', 'T3出行', '享道', '顺风车', '哈啰顺风车', '专车', '快车'],
  train_flight: ['高铁', '火车', '动车', '12306', '铁路', '火车票'],
  flight: ['飞机', '机票', '航班', '携程机票', '航旅', '机场大巴'],
  fuel: ['加油', '油费', '中石化', '中石油', '壳牌', '充电', '电车充电', '特来电', '星星充电', '超充'],
  parking: ['停车', '停车费', '地库', '车位费', '临停'],
  car_maintenance: ['保养', '机油', '滤芯', '4S店', '轮胎', '补胎', '换胎'],
  bike_ebike: ['共享单车', '哈啰单车', '美团单车', '青桔单车', '骑行卡'],
  shared_ebike: ['共享电动车', '共享电单车', '小电驴'],
  taxi: ['出租车', '的士', '扬招'],
  designated_driver: ['代驾', 'e代驾', '滴滴代驾'],
  car_rental: ['租车', '神州租车', '一嗨租车', '联动云'],
  etc_recharge: ['ETC', '高速卡'],
  highway_toll: ['高速', '过路费', '过桥费', '高速费'],
  car_wash: ['洗车', '打蜡', '镀晶', '精洗', '内饰清洗'],
  car_repair: ['修车', '钣金', '喷漆', '电瓶', '刹车片'],
  car_accessories: ['行车记录仪', '脚垫', '车载支架', '玻璃水', '雨刮器', '香薰车载'],
  car_insurance: ['车险', '交强险', '商业险', '车船税'],
  vehicle_inspection: ['年检', '上线检车'],
  traffic_fine: ['违章', '违停', '交管12123', '扣分罚款'],
  driving_school: ['驾校', '科一', '科二', '科三', '学车'],

  // 购物消费 & 商超小商品
  supermarket_shopping: ['超市', '商超', '大润发', '沃尔玛', '山姆', '开市客', 'Costco', '永辉', '盒马', '华润万家', '物美', '胖东来', '麦德龙', '便利店', '全家', '罗森', '711', '7-11', '美宜佳', '屈臣氏', '名创优品', '小卖部', '杂货店'],
  shopping: ['日用', '百货', '小商品', '纸巾', '抽纸', '卷纸', '卫生纸', '湿巾', '湿厕纸', '棉柔巾', '垃圾袋', '保鲜膜', '保鲜袋', '锡纸', '衣架', '夹子', '电池', '5号电池', '7号电池', '插排', '插线板', '拖鞋', '雨伞', '毛巾', '浴巾', '牙刷', '牙膏', '漱口水', '牙线', '棉签', '化妆棉', '镜子', '梳子', '指甲剪', '剃须刀', '挂钩', '粘钩', '剪刀', '美工刀', '打火机', '香薰', '除味剂', '樟脑丸', '鞋垫', '暖宝宝', '冰袋', '保温杯', '水杯'],
  online_bundle_shopping: ['淘宝', '天猫', '京东', '拼多多', '抖音商城', '唯品会', '合单', '凑单', '网购'],
  platform_membership: ['88VIP', '京东Plus', '山姆会员', '盒马X会员', '美团神会员', '饿了么吃货卡', '拼多多省钱月卡', '省钱卡'],
  personal_care: ['理发', '剪头', '剪发', '烫发', '染发', '洗发水', '护发素', '沐浴露', '身体乳', '护手霜', '润唇膏', '搓澡', '卫生巾', '护垫', '棉条', '止汗露', '个护'],
  clothing: ['衣服', '服装', 'T恤', '卫衣', '衬衫', '外套', '羽绒服', '裤子', '牛仔裤', '裙子', '鞋子', '运动鞋', '皮鞋', '凉鞋', '优衣库', '耐克', '阿迪', '帽子', '围巾', '皮带'],
  underwear_socks: ['内衣', '内裤', '文胸', '袜子', '秋衣', '保暖内衣', '睡衣'],
  beauty: ['美妆', '护肤', '化妆品', '防晒', '洗面奶', '洁面', '爽肤水', '乳液', '面霜', '精华', '面膜', '眼霜', '口红', '唇釉', '粉底', '气垫', '散粉', '眉笔', '卸妆水', '卸妆油', '香水', '美甲', '美容'],
  digital_goods: ['数码', '手机', '电脑', '笔记本电脑', '平板', 'iPad', '耳机', 'AirPods', '手表', 'Apple Watch', '手环', '音响', '相机', '路由器', '移动硬盘', 'U盘', '充电宝'],
  computer_accessories: ['键盘', '鼠标', '鼠标垫', '显示器', '支架', '拓展坞', '网卡', '内存条', '固态硬盘', 'SSD', '散热器', '电脑包'],
  phone_accessories: ['手机壳', '钢化膜', '贴膜', '数据线', '充电线', '充电头', '快充', '磁吸支架', '手机膜', 'Type-C'],
  office_supplies: ['办公', 'a4', 'A4纸', '打印纸', '复印纸', '墨盒', '硒鼓', '碳粉', '文件夹', '档案袋', '耗材', '胶带', '标签纸', '工位', '计算器', '白板笔'],
  mother_baby: ['奶粉', '纸尿裤', '尿不湿', '奶瓶', '湿巾婴儿', '婴儿车', '安全座椅', '玩具', '童装'],
  express_postage: ['快递', '顺丰', '菜鸟', '中通', '圆通', '韵达', '申通', '极兔', '京东快递', '寄件', '邮费', '运费', '闪送', '跑腿', '同城急送'],
  flowers_plants: ['鲜花', '花束', '多肉', '绿萝', '盆栽', '花盆'],
  gifts: ['礼品', '礼盒', '包装纸', '贺卡', '伴手礼'],
  designer_toys: ['泡泡玛特', '手办', '乐高', '积木', '模型', '高达'],
  second_hand_purchase: ['闲鱼', '转转', '多抓鱼', '二手'],
  repair_parts: ['零件', '螺丝', '胶水', '502', '电工胶带', '五金', '扳手', '螺丝刀'],

  // 居家生活 & 家居小商品
  housing: ['房租', '租房', '月租', '合租', '自如'],
  mortgage: ['房贷', '按揭', '月供', '公积金贷款', '商贷'],
  utilities: ['水电', '电费', '水费', '燃气', '燃气费', '煤气', '天然气', '水电煤'],
  property_management: ['物业', '物业费', '管理费', '公摊'],
  internet_tv: ['宽带', '话费', '流量', '手机费', '网费', '光纤', '中国移动', '中国联通', '中国电信', '广电'],
  furniture_appliance: ['家具', '家电', '空调', '冰箱', '洗衣机', '电饭煲', '吹风机', '微波炉', '空气炸锅', '扫地机', '吸尘器', '净水器', '加湿器', '风扇', '台灯', '书桌', '人体工学椅', '沙发', '宜家'],
  home_repair: ['家政', '保洁', '阿姨', '洗衣店', '干洗', '上门维修', '疏通', '开锁', '换锁', '家电清洗'],
  kitchenware: ['厨具', '餐具', '锅', '炒锅', '平底锅', '汤锅', '碗', '盘子', '筷子', '勺子', '菜板', '砧板', '菜刀', '削皮刀', '饭盒', '便当盒', '保鲜盒', '密封罐', '滤网', '一次性碗', '一次性筷子', '一次性杯子'],
  home_goods: ['清洁', '洗衣液', '洗衣凝珠', '洗衣粉', '柔顺剂', '肥皂', '香皂', '洗手液', '洗洁精', '洗碗块', '洁厕灵', '84消毒液', '消毒液', '漂白剂', '油污净', '管道疏通剂', '抹布', '百洁布', '钢丝球', '海绵擦', '拖把', '扫把', '簸箕', '粘毛器', '除螨', '空气清新剂'],
  storage_supplies: ['收纳', '收纳盒', '收纳箱', '整理箱', '压缩袋', '真空袋', '置物架', '挂篮', '鞋盒', '脏衣篮', '文件盒'],
  bedding: ['四件套', '床单', '被套', '枕头', '枕套', '被子', '夏凉被', '毛毯', '床垫', '凉席', '蚊帐', '抱枕'],
  locks_keys: ['配钥匙', '门禁卡', '智能锁', '挂锁'],
  heating_fee: ['取暖费', '暖气费', '供暖'],
  moving_storage: ['搬家', '货拉拉', '快狗打车', '迷你仓'],
  pet: ['宠物', '猫咪', '狗狗'],
  pet_food: ['猫粮', '狗粮', '猫条', '罐头', '冻干', '宠物零食'],
  pet_supplies: ['猫砂', '猫砂盆', '牵引绳', '猫抓板', '宠物窝', '除臭喷雾'],
  pet_medical: ['宠物医院', '驱虫', '宠物疫苗', '绝育'],
  pet_grooming: ['宠物洗澡', '宠物美容', '剪毛'],

  // 医疗健康
  healthcare: ['医院', '挂号', '门诊', '看病', '急诊', '复诊', '诊所'],
  medicine: ['买药', '药店', '药房', '感冒药', '退烧药', '布洛芬', '连花清瘟', '消炎药', '止咳', '肠胃药', '美团买药', '叮当快药'],
  wellness: ['体检', '美年大健康', '爱康国宾', '慈铭', '入职体检'],
  dental: ['牙科', '口腔', '洗牙', '补牙', '拔牙', '智齿', '根管'],
  glasses_contacts: ['眼镜', '配镜', '隐形眼镜', '美瞳', '护理液', '镜片', 'JINS', '宝岛眼镜'],
  supplements: ['维生素', '鱼油', '钙片', '蛋白粉', '益生菌', '褪黑素', '保健品', '叶黄素'],
  care_supplies: ['创可贴', '碘伏', '纱布', '医用口罩', '体温计', '血压计', '酒精棉片', '护膝', '膏药'],
  fitness: ['健身', '健身房', '游泳', '羽毛球', '篮球', '跑步', '瑜伽', '普拉提', '乐刻', '超级猩猩'],

  // 学习成长
  stationery: ['文具', '耗材', 'a4', 'A4纸', '打印纸', '复印纸', '中性笔', '圆珠笔', '钢笔', '铅笔', '橡皮', '尺子', '笔记本', '草稿纸', '便利贴', '便签', '墨盒', '硒鼓', '文件夹', '订书机', '订书针', '回形针', '燕尾夹', '胶带', '双面胶', '固体胶', '荧光笔', '修正带', '文件袋'],
  print_copy: ['打印', '复印', '扫描', 'a4', '彩印', '装订', '照相', '证件照', '图文店'],
  books: ['买书', '图书', '书籍', '电子书', '教材', '教辅', '当当', '京东图书', '多抓鱼买书'],
  education: ['培训', '课程', '网课', '辅导', '英语', '雅思', '托福'],
  exams: ['考试', '报名费', '四六级', '软考', '教资', 'CPA', '考研报名'],
  knowledge_pay: ['得到', '知识星球', '专栏', '小报童', '付费文章'],
  software_tools: ['软件', 'WPS', 'Office', 'Notion', 'Obsidian', '1Password', 'JetBrains', 'Adobe', 'App Store'],
  ai_tools: ['ChatGPT', 'OpenAI', 'Claude', 'Cursor', 'Copilot', 'Gemini', 'Midjourney', 'DeepSeek', 'API充值'],
  cloud_service: ['iCloud', '百度网盘', '夸克网盘', '阿里云盘', '阿里云', '腾讯云', 'Cloudflare', 'VPS', '云服务器', '域名', '对象存储'],
  productivity_software: ['效率软件', '滴答清单', '印象笔记', 'Flomo', 'Raycast'],

  // 休闲娱乐
  subscriptions: ['影音会员', '爱奇艺', '腾讯视频', '优酷', '芒果TV', 'B站', '大会员', 'Netflix', 'YouTube', 'Disney+'],
  music_membership: ['网易云', 'QQ音乐', '酷狗', 'Spotify', 'Apple Music', '喜马拉雅'],
  reading_membership: ['微信读书', 'Kindle', '起点', '晋江', '知乎盐选'],
  movies: ['电影', '电影票', '淘票票', '猫眼', '话剧', '脱口秀', '演出'],
  games: ['游戏', 'Steam', 'Switch', 'PS5', 'Xbox', '点卡', '充值', '皮肤', '月卡', '抽卡', '加速器', 'UU加速器', '雷神加速器'],
  travel: ['旅行', '旅游', '跟团', '签证', '自由行'],
  hotel: ['酒店', '民宿', '住宿', '青旅', '宾馆', '亚朵', '全季', '汉庭', '如家', '希尔顿', '万豪', '爱彼迎'],
  tickets: ['门票', '景点', '迪士尼', '环球影城', '动物园', '植物园', '公园'],
  ktv: ['KTV', '唱歌', '量贩'],
  hot_spring_bath: ['洗浴', '温泉', '汗蒸', '足疗', '泡澡'],

  // 家庭人情 & 金融
  red_packet: ['红包', '微信红包', '礼金', '份子钱', '随礼'],
  wedding_gift_money: ['婚礼', '结婚份子', '喜酒'],
  lucky_money: ['压岁钱', '过年红包'],
  festival_gifts: ['年货', '月饼', '粽子', '中秋礼', '春节礼'],
  social: ['请客', '送礼', '伴手礼', '烟酒礼品'],
  bank_fee: ['手续费', '汇款费', '取现费', '跨行费', '短信费'],
  insurance: ['保险', '医疗险', '意外险', '重疾险', '寿险', '百万医疗', '惠民保'],
  social_security_housing_fund: ['社保', '医保', '公积金', '灵活就业'],
  tax: ['个税', '补税', '个人所得税'],
  fine: ['罚款', '违约金', '滞纳金'],
  reimbursable_expense: ['垫付', '差旅垫付', '公司垫付', '代垫'],

  // 收入
  salary: ['工资', '薪水', '发薪', '月薪', '底薪', '薪资'],
  bonus: ['奖金', '绩效', '季度奖', '项目奖'],
  year_end_bonus: ['年终奖', '十三薪'],
  allowance: ['补贴', '津贴', '餐补', '交通补', '房补'],
  sidejob: ['兼职', '副业', '外快', '接单', '私活'],
  reimbursement: ['报销', '差旅报销', '费用报销'],
  interest_income: ['利息', '余额宝', '零钱通', '活期利息', '定期利息'],
  investment_income: ['理财收益', '基金收益', '固收'],
  dividend_income: ['分红', '股息', '派息'],
  rent_income: ['收租', '房租收入'],
  gift: ['收红包', '礼金收入', '转账红包'],
  refund: ['退款', '退货', '退差价', '保价'],
  cashback: ['返现', '立减', '红包返现', '信用卡返现', '晒单返现'],
  sale_income: ['闲鱼卖出', '二手出售', '出闲置', '转卖', '回血'],
  tax_refund: ['退税', '个税退税', '汇算清缴'],
  deposit_refund: ['退押金', '押金退回'],
};

const KEYWORD_SPLIT = /[\s,，、;；/|]+/;

export function parseCategoryKeywords(note?: string): string[] {
  if (!note) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of note.split(KEYWORD_SPLIT)) {
    const token = raw.trim();
    if (!token) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

export function categoryKeywordsFor(category: { id: string; note?: string }): string[] {
  const custom = parseCategoryKeywords(category.note);
  const builtIn = BUILT_IN_CATEGORY_KEYWORDS[category.id] ?? [];
  if (!custom.length) return [...builtIn];
  if (!builtIn.length) return custom;
  const seen = new Set(custom.map((item) => item.toLowerCase()));
  const out = [...custom];
  for (const kw of builtIn) {
    const key = kw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
  }
  return out;
}

export interface CategoryMatchResult {
  score: number;
  matchedKeyword?: string;
}

export function scoreCategoryMatch(
  option: { label: string; name?: string; parentName?: string; keywords?: readonly string[] },
  query: string,
): CategoryMatchResult {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 1 };
  const child = (option.name ?? option.label.split('/').at(-1) ?? option.label).trim().toLowerCase();
  const parent = (option.parentName ?? '').trim().toLowerCase();
  const label = option.label.trim().toLowerCase();

  if (child === q) return { score: 100 };
  if (child.startsWith(q)) return { score: 85 };

  let bestKeywordScore = 0;
  let bestKeyword: string | undefined;
  for (const kw of option.keywords ?? []) {
    const k = kw.trim().toLowerCase();
    if (!k) continue;
    if (k === q) {
      bestKeywordScore = 82;
      bestKeyword = kw;
      break;
    }
    if (k.startsWith(q) && bestKeywordScore < 68) {
      bestKeywordScore = 68;
      bestKeyword = kw;
    } else if (k.includes(q) && bestKeywordScore < 62) {
      bestKeywordScore = 62;
      bestKeyword = kw;
    } else if (k.length >= 2 && q.includes(k) && bestKeywordScore < 60) {
      bestKeywordScore = 60;
      bestKeyword = kw;
    }
  }

  if (child.includes(q)) return bestKeywordScore > 75 ? { score: bestKeywordScore, matchedKeyword: bestKeyword } : { score: 75 };
  if (bestKeywordScore > 0) return { score: bestKeywordScore, matchedKeyword: bestKeyword };
  if (parent && parent.includes(q)) return { score: 40 };
  if (label.includes(q)) return { score: 30 };
  return { score: 0 };
}

export function matchCategoryByText<T extends { value: string; label: string; name?: string; keywords?: readonly string[]; hidden?: boolean; catalogOnly?: boolean; inactive?: boolean }>(
  text: string,
  options: readonly T[],
): { option: T; matchedKeyword: string; score: number } | null {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return null;
  let best: { option: T; matchedKeyword: string; score: number } | null = null;
  for (const option of options) {
    if (option.inactive || option.catalogOnly) continue;
    const child = (option.name ?? option.label.split('/').at(-1) ?? '').trim();
    const childLower = child.toLowerCase();
    let score = 0;
    let matchedKeyword = '';

    if (childLower.length >= 2 && normalized.includes(childLower)) {
      score = 70 + Math.min(20, childLower.length * 2);
      matchedKeyword = child;
    }
    for (const kw of option.keywords ?? []) {
      const k = kw.trim().toLowerCase();
      if (k.length < 2) continue;
      if (!normalized.includes(k)) continue;
      const candidateScore = 65 + Math.min(25, k.length * 3);
      if (candidateScore > score) {
        score = candidateScore;
        matchedKeyword = kw;
      }
    }
    if (score > 0 && (!best || score > best.score || (score === best.score && !option.hidden && best.option.hidden))) {
      best = { option, matchedKeyword, score };
    }
  }
  return best;
}
