import { parseCategoryKeywords } from '@zichan/core';

/**
 * Built-in search keywords for fixed-asset leaf categories.
 * Every key MUST match an ID in `DEFAULT_FIXED_ASSET_CATEGORIES`.
 */
export const FIXED_CATEGORY_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  // 数码电子
  'fixed-electronics-phone': ['iPhone', '苹果手机', '华为', 'Mate', 'Pura', '小米', 'Redmi', '红米', 'OPPO', 'vivo', '一加', 'OnePlus', '三星', 'Galaxy', '荣耀', '魅族', '努比亚', 'Pixel', '折叠屏', '备用机', '智能手机'],
  'fixed-electronics-tablet': ['iPad', 'MatePad', '小米平板', 'Surface', '三星平板', '平板电脑', '手写板', '数位板'],
  'fixed-electronics-computer': ['MacBook', 'Mac', 'iMac', 'Mac mini', 'ThinkPad', '笔记本', '笔记本电脑', '台式机', '主机', 'Mini主机', '迷你主机', '一体机', '游戏本', '轻薄本', '组装机', '工作站'],
  'fixed-electronics-display': ['屏幕', '显示屏', '4K显示器', '电竞屏', '带鱼屏', '便携屏', '副屏', '墨水屏显示器'],
  'fixed-electronics-camera': ['单反', '微单', '索尼', 'Sony', '佳能', 'Canon', '尼康', 'Nikon', '富士', 'Fuji', '松下', '理光', 'GR', '徕卡', '拍立得', '胶片机', '摄像机', '卡片机'],
  'fixed-electronics-audio': ['功放', '解码器', 'DAC', '蓝光机', '播放器', '黑胶唱机', 'CD机', '家庭影院', '回音壁', 'Soundbar', '投影幕布'],
  'fixed-electronics-headphone': ['AirPods', '蓝牙耳机', '降噪耳机', '头戴式耳机', '骨传导', '入耳式', '音箱', '蓝牙音箱', 'HomePod', 'Bose', 'JBL', '马歇尔', 'Marshall', '索尼耳机', '监听耳机'],
  'fixed-electronics-game': ['PS5', 'PlayStation', 'Switch', '任天堂', 'Xbox', 'Steam Deck', '掌机', '游戏机', '手柄', '方向盘', '街机摇杆'],
  'fixed-electronics-wearable': ['Apple Watch', '智能手表', '手环', '小米手环', '华为手表', '佳明', 'Garmin', '运动手表', '智能戒指'],
  'fixed-electronics-peripheral': ['键盘', '机械键盘', '静电容', '鼠标', '罗技', '雷蛇', '触控板', 'Trackpad', '鼠标垫', '扩展坞', '拓展坞', 'KVM', '摄像头', '手托'],
  'fixed-electronics-component': ['显卡', 'GPU', 'RTX', 'CPU', '处理器', '主板', '内存条', '固态硬盘', 'SSD', '机械硬盘', '电源', '机箱', '散热器', '水冷', '风扇', '采集卡', '声卡', '充电头', '数据线', '氮化镓'],
  'fixed-electronics-network': ['路由器', '光猫', '交换机', '软路由', 'AP', 'Mesh', '随身WiFi', '网卡', '网桥', '旁路由'],
  'fixed-electronics-power': ['充电宝', '移动电源', '户外电源', '储能电源', 'UPS', '不间断电源', '太阳能板', '无线充电器', 'MagSafe'],
  'fixed-electronics-drone': ['大疆', 'DJI', '无人机', '航拍', 'GoPro', 'Insta360', '影石', 'Pocket', 'Action', '运动相机', '全景相机', '云台', '稳定器'],
  'fixed-electronics-ereader': ['Kindle', '文石', '掌阅', '汉王', '电纸书', '墨水屏', '阅读器', 'Kobo'],
  'fixed-electronics-nas': ['群晖', 'Synology', '威联通', 'QNAP', '极空间', '绿联NAS', '飞牛', '服务器', '机柜', '硬盘柜'],
  'fixed-electronics-vr': ['Vision Pro', 'Quest', 'PICO', 'VR眼镜', 'AR眼镜', 'XREAL', '雷鸟', '头显'],
  'fixed-electronics-lens': ['镜头', '定焦', '变焦', '三脚架', '闪光灯', '补光灯', '柔光箱', '滤镜', 'UV镜', '摄影包', '防潮箱', '电池手柄'],
  'fixed-electronics-mic': ['麦克风', '话筒', '领夹麦', '无线麦', '声卡', '调音台', '直播支架', '提词器', '监听音箱'],
  'fixed-electronics-translator': ['词典笔', '翻译机', '学习机', '点读笔', '复读机', '错题打印机', '录音笔'],
  'fixed-electronics-walkie': ['对讲机', '手台', 'AirTag', '定位器', '追踪器', '防丢器'],

  // 家用电器
  'fixed-appliance-washer': ['滚筒洗衣机', '波轮洗衣机', '迷你洗衣机', '内衣洗衣机', '壁挂洗衣机'],
  'fixed-appliance-fridge': ['冰箱', '冰柜', '冷柜', '红酒柜', '车载冰箱', '小冰箱', '制冰机'],
  'fixed-appliance-aircon': ['挂机', '柜机', '中央空调', '风管机', '移动空调', '空调外机'],
  'fixed-appliance-tv': ['电视', '电视机', '投影仪', '极米', '坚果', '当贝', '激光电视', '电视盒子', 'Apple TV'],
  'fixed-appliance-kitchen': ['电饭煲', '微波炉', '破壁机', '豆浆机', '榨汁机', '电压力锅', '高压锅', '电磁炉', '电水壶', '养生壶', '面包机', '厨师机', '绞肉机', '电饼铛', '煮蛋器', '酸奶机'],
  'fixed-appliance-cleaning': ['扫地机器人', '扫拖一体', '洗地机', '吸尘器', '戴森', 'Dyson', '石头', '科沃斯', '追觅', '添可', '擦窗机器人', '布艺清洗机', '蒸汽拖把'],
  'fixed-appliance-water': ['热水器', '燃气热水器', '电热水器', '空气能', '净水器', 'RO净水', '前置过滤器', '软水机', '管线机', '即热饮水机', '小厨宝'],
  'fixed-appliance-air': ['空气净化器', '加湿器', '除湿机', '新风机', '新风系统', '香薰机'],
  'fixed-appliance-climate': ['电风扇', '空气循环扇', '塔扇', '无叶风扇', '取暖器', '踢脚线', '油汀', '小太阳', '暖风机', '电热毯', '水暖毯'],
  'fixed-appliance-care': ['吹风机', '戴森吹风机', '剃须刀', '理发器', '卷发棒', '直发器', '脱毛仪', '洁面仪', '电动修眉刀', '鼻毛修剪器'],
  'fixed-appliance-dryer': ['烘干机', '干衣机', '热泵烘干', '洗烘一体机', '洗烘套装'],
  'fixed-appliance-dishwasher': ['洗碗机', '嵌入式洗碗机', '台式洗碗机', '水槽洗碗机'],
  'fixed-appliance-coffee': ['咖啡机', '意式咖啡机', '半自动', '胶囊咖啡机', '磨豆机', '饮水机', '茶吧机', '气泡水机'],
  'fixed-appliance-iron': ['挂烫机', '电熨斗', '衣物护理机', '毛球修剪器', '烘鞋器'],
  'fixed-appliance-rangehood': ['油烟机', '抽油烟机', '燃气灶', '煤气灶', '集成灶', '烟灶套装'],
  'fixed-appliance-oven': ['烤箱', '电烤箱', '微蒸烤', '蒸烤箱', '空气炸锅', '蒸锅', '多士炉'],
  'fixed-appliance-sterilizer': ['消毒柜', '除螨仪', '紫外线消毒', '果蔬清洗机', '臭氧机'],

  // 车辆出行
  'fixed-vehicle-car': ['小汽车', '轿车', 'SUV', 'MPV', '新能源车', '电车', '油车', '混动', '特斯拉', 'Tesla', '比亚迪', 'BYD', '理想', '蔚来', '小鹏', '小米SU7', '宝马', '奔驰', '奥迪', '丰田', '本田'],
  'fixed-vehicle-motorcycle': ['摩托', '机车', '踏板车', '仿赛', '街车', '巡航', '拉力车', '春风', '豪爵', '雅马哈', '川崎', '杜卡迪'],
  'fixed-vehicle-ebike': ['电瓶车', '电动自行车', '电动摩托', '九号', 'Ninebot', '小牛', '雅迪', '爱玛', '台铃', '绿源'],
  'fixed-vehicle-bike': ['单车', '公路车', '山地车', '折叠车', '死飞', '捷安特', '美利达', '迪卡侬', '喜德盛', '大行', '小布', 'Brompton'],
  'fixed-vehicle-accessory': ['充气泵', '胎压监测', '洗车机', '应急启动电源', '搭电宝', '车载吸尘器', '车衣', '脚垫', '座椅套'],
  'fixed-vehicle-scooter': ['平衡车', '电动滑板车', '滑板', '陆冲', '长板', '独轮车'],
  'fixed-vehicle-charger': ['充电桩', '家充桩', '随车充', '放电枪', '车载逆变器', '车载冰箱'],
  'fixed-vehicle-gear': ['头盔', '骑行服', '骑行裤', '锁鞋', '码表', '车灯', '手套', '护膝', '雨衣', '安全座椅'],
  'fixed-vehicle-dashcam': ['行车记录仪', '流媒体后视镜', '车载导航', 'CarPlay', 'CarLife', 'HUD', '抬头显示', 'ETC'],
  'fixed-vehicle-roof': ['车顶箱', '车顶行李架', '自行车架', '拖车钩', '尾箱', '边箱'],
  'fixed-vehicle-boat': ['皮划艇', '桨板', 'SUP', '冲锋舟', '充气船', '游艇', '橡皮艇'],

  // 家居生活
  'fixed-home-furniture': ['沙发', '餐桌', '茶几', '书桌', '衣柜', '床架', '电视柜', '鞋柜', '书柜', '床头柜', '斗柜', '餐椅', '梳妆台', '边几'],
  'fixed-home-bedding': ['床垫', '乳胶床垫', '记忆棉', '枕头', '蚕丝被', '羽绒被', '鹅绒被', '被芯', '四件套'],
  'fixed-home-decoration': ['地板', '瓷砖', '木门', '防盗门', '断桥铝', '封阳台', '橱柜', '吊顶', '壁纸', '定制衣柜'],
  'fixed-home-cookware': ['炒锅', '平底锅', '不粘锅', '铸铁锅', '珐琅锅', '砂锅', '高压锅', '菜刀', '刀具套装', '砧板', '餐具套装', '保温壶'],
  'fixed-home-smarthome': ['米家', 'HomeKit', 'Aqara', '绿米', '网关', '智能开关', '人体传感器', '电动窗帘', '智能插座', '中控屏', '智能音箱', '小爱同学', '天猫精灵'],
  'fixed-home-tool': ['工具箱', '螺丝刀', '扳手', '钳子', '锤子', '卷尺', '梯子', '人字梯', '热熔胶枪', '拉车', '小推车'],
  'fixed-home-outdoor': ['露营车', '蛋卷桌', '月亮椅', '克米特椅', '卡式炉', '焚火台', '户外灯', '保温箱', '冰桶', '登山杖', '手电筒', '头灯'],
  'fixed-home-security': ['监控', '摄像头', '可视门铃', '猫眼', '烟雾报警器', '燃气报警器', '水浸传感器', '灭火器'],
  'fixed-home-lighting': ['吸顶灯', '吊灯', '台灯', '护眼灯', '落地灯', '屏幕挂灯', '床头灯', '筒灯', '射灯', '灯带'],
  'fixed-home-pet': ['自动猫砂盆', '自动喂食器', '宠物饮水机', '烘干箱', '猫爬架', '宠物推车', '航空箱', '牵引绳'],
  'fixed-home-baby': ['婴儿车', '溜娃神器', '安全座椅', '提篮', '婴儿床', '餐椅', '学步车', '背带', '腰凳'],
  'fixed-home-baby-appliance': ['吸奶器', '温奶器', '调奶器', '消毒锅', '辅食机', '恒温壶', '摇奶器', '理发器'],
  'fixed-home-bath': ['智能马桶', '马桶盖', '花洒', '浴缸', '浴室柜', '浴霸', '电热毛巾架', '水龙头', '台盆'],
  'fixed-home-garden': ['鱼缸', '过滤桶', '水草灯', '加热棒', '割草机', '高压水枪', '花架', '浇花器', '补光灯'],
  'fixed-home-storage': ['置物架', '洞洞板', '收纳箱', '整理箱', '鞋架', '衣帽架', '推车置物架', '抽屉柜'],
  'fixed-home-lock': ['智能门锁', '指纹锁', '人脸锁', '保险箱', '保险柜', '密码箱'],
  'fixed-home-curtain': ['窗帘', '百叶窗', '蜂巢帘', '地毯', '挂画', '装饰画', '穿衣镜', '全身镜'],
  'fixed-home-tea': ['茶具', '紫砂壶', '盖碗', '茶盘', '茶台', '手冲壶', '法压壶', '摩卡壶', '醒酒器', '红酒杯', '保温杯'],
  'fixed-home-tent': ['帐篷', '天幕', '睡袋', '防潮垫', '充气床垫', '气垫床', '野餐垫'],
  'fixed-home-mahjong': ['麻将机', '全自动麻将', '麻将桌', '扑克桌', '象棋', '围棋', '桌游'],

  // 个人用品
  'fixed-personal-sport': ['哑铃', '杠铃', '壶铃', '瑜伽垫', '跳绳', '引体向上', '弹力带', '泡沫轴', '护具', '泳镜', '滑冰鞋', '轮滑鞋'],
  'fixed-personal-bag': ['双肩包', '背包', '电脑包', '斜挎包', '托特包', '手提包', '钱包', '卡包', '腰包', '公文包', 'LV', 'Gucci', 'Coach', '始祖鸟'],
  'fixed-personal-luggage': ['拉杆箱', '登机箱', '托运箱', '日默瓦', 'Rimowa', '新秀丽', '地平线8号', '旅行箱'],
  'fixed-personal-watch': ['机械表', '石英表', '劳力士', '欧米茄', '浪琴', '卡西欧', 'G-Shock', '天梭', '精工', '西铁城', '腕表'],
  'fixed-personal-eyewear': ['近视镜', '太阳镜', '墨镜', '防蓝光眼镜', '隐形眼镜清洗机', '护眼仪', '眼部按摩仪'],
  'fixed-personal-clothing': ['羽绒服', '冲锋衣', '大衣', '西装', '风衣', '夹克', '始祖鸟', '北面', '加拿大鹅', '皮衣', '羊绒衫', '汉服'],
  'fixed-personal-shoes': ['跑鞋', '运动鞋', '球鞋', '皮鞋', '靴子', '马丁靴', '徒步鞋', '登山鞋', 'AJ', 'Nike', 'Adidas', '亚瑟士', '萨洛蒙', 'Hoka'],
  'fixed-personal-jewelry': ['黄金', '金条', '金饰', '钻戒', '项链', '手链', '手镯', '耳环', '翡翠', '玉石', '珍珠', '铂金'],
  'fixed-personal-instrument': ['吉他', '电吉他', '钢琴', '电钢琴', '电子琴', '尤克里里', '小提琴', '古筝', '二胡', '架子鼓', '萨克斯', '口琴', 'MIDI键盘'],
  'fixed-personal-collection': ['邮票', '纪念币', '古玩', '字画', '签售', '黑胶唱片', '球星卡', '卡牌', '古董'],
  'fixed-personal-toy': ['手办', '高达', 'Gunpla', '盲盒', '泡泡玛特', '模型', '兵人', '雕像', '棉花娃娃', 'BJD', '变形金刚'],
  'fixed-personal-health': ['血压计', '血糖仪', '血氧仪', '体温枪', '耳温枪', '体脂秤', '拔罐器', '艾灸仪', '理疗灯'],
  'fixed-personal-beauty': ['美容仪', '射频仪', '红蓝光', '大排灯', '雅萌', '宙斯', '黑头仪', '蒸脸仪', '导入仪', '美甲灯'],
  'fixed-personal-fishing': ['鱼竿', '钓竿', '路亚', '纺车轮', '水滴轮', '钓箱', '钓椅', '抄网', '鱼护', '探鱼器'],
  'fixed-personal-optics': ['望远镜', '双筒望远镜', '天文望远镜', '显微镜', '测距仪', '夜视仪', '放大镜'],
  'fixed-personal-fitness-machine': ['跑步机', '走步机', '动感单车', '椭圆机', '划船机', '健身车', '综合训练器', '史密斯机'],
  'fixed-personal-racket': ['羽毛球拍', '网球拍', '乒乓球拍', '尤尼克斯', 'Yonex', '李宁', '胜利', '篮球', '足球', '高尔夫球杆', '台球杆'],
  'fixed-personal-ski': ['滑雪板', '单板', '双板', '雪服', '雪镜', '潜水镜', '脚蹼', '潜水电脑表', '攀岩鞋', '安全带', '主锁'],
  'fixed-personal-sewing': ['缝纫机', '锁边机', '绣花机', '编织机', '皮具工具', '木工工具', '雕刻机'],
  'fixed-personal-kids-toy': ['乐高', 'LEGO', '积木', '儿童自行车', '平衡车', '滑板车', '遥控车', '早教机', '点读机', '玩偶'],

  // 医疗健康
  'fixed-health-ventilator': ['呼吸机', '制氧机', '瑞思迈', '飞利浦呼吸机', '鱼跃', '氧气瓶'],
  'fixed-health-monitor': ['血压计', '欧姆龙', '血糖仪', '尿酸仪', '血氧仪', '体脂秤', '心电仪', '体温计'],
  'fixed-health-massage': ['按摩椅', '筋膜枪', '颈椎按摩仪', '腰部按摩仪', '足浴盆', '泡脚桶', '理疗仪', '经络仪'],
  'fixed-health-oral': ['电动牙刷', '飞利浦牙刷', '欧乐B', '冲牙器', '水牙线', '洁牙仪', '牙刷消毒器'],
  'fixed-health-hearing': ['助听器', '放大镜', '助视器', '骨传导助听'],
  'fixed-health-nebulizer': ['雾化器', '吸痰器', '洗鼻器', '吸鼻器', '护理床', '防褥疮气垫'],
  'fixed-health-rehab': ['轮椅', '电动轮椅', '拐杖', '助行器', '护腰', '护膝', '矫姿带', '牵引器'],
  'fixed-health-sleep': ['止鼾器', '止鼾枕', '睡眠监测', '白噪音机', '睡眠仪', '助眠灯'],

  // 办公与工具
  'fixed-work-office': ['碎纸机', '打卡机', '考勤机', '验钞机', '点钞机', '白板', '电话机', '会议音箱', '翻页笔', '计算器'],
  'fixed-work-desk': ['人体工学椅', '办公椅', '电竞椅', '升降桌', '电动升降桌', '办公桌', '显示器支架', '脚踏', '赫曼米勒', '保友', '永艺', '西昊'],
  'fixed-work-printer': ['打印机', '激光打印机', '喷墨打印机', '惠普', 'HP', '佳能打印机', '爱普生', '兄弟', '扫描仪', '标签打印机', '热敏打印机', '复印机'],
  'fixed-work-storage': ['移动硬盘', 'U盘', '固态U盘', '内存卡', 'SD卡', 'TF卡', 'CFexpress', '硬盘盒', '光驱', '读卡器', '雷电硬盘盒'],
  'fixed-work-production': ['缝纫机', '切割机', '热压机', '封口机', '真空包装机', '贴标机', '流水线'],
  'fixed-work-measure': ['激光测距仪', '水平仪', '游标卡尺', '千分尺', '电子秤', '厨房秤', '温湿度计', '甲醛检测仪', '噪音计', '照度计'],
  'fixed-work-book': ['专业书', '工具书', '教材', '画册', '词典', '精装书', '技术书籍'],
  'fixed-work-maker': ['3D打印机', '拓竹', 'Bambu', '激光雕刻机', 'CNC', '电烙铁', '热风枪', '示波器', '树莓派', 'Arduino', '涂装泵'],
  'fixed-work-stationery': ['钢笔', '万宝龙', '百乐', '凌美', 'LAMY', '派克', '墨水', '手账本', '裁纸刀', '装订机'],
  'fixed-work-powertool': ['电钻', '手电钻', '冲击钻', '电动螺丝刀', '角磨机', '电锯', '曲线锯', '博世', '牧田', '得伟', '威克士', '东成', '洗车机'],
  'fixed-work-lab': ['万用表', '示波器', '热成像仪', '可调电源', '电桥', '显微镜', '焊台', 'BGA', '逻辑分析仪'],
  'fixed-work-shredder': ['碎纸机', '塑封机', '过塑机', '装订机', '打孔机', '切纸机', '压痕机'],
  'fixed-work-commercial': ['收银机', 'POS机', '扫码枪', '小票机', '冰柜', '商用咖啡机', '展示柜', '货架', '点餐机'],

  // 房产与不动产
  'fixed-property-house': ['房子', '住宅', '商品房', '公寓', '别墅', '自建房', '安置房', '期房', '二手房'],
  'fixed-property-parking': ['车位', '产权车位', '人防车位', '车库', '储藏室', '地下室'],
  'fixed-property-commercial': ['商铺', '门面', '写字楼', '厂房', '仓库', '土地', '农房'],

  // 其他物品
  'fixed-other-unclassified': ['未分类', '待整理', '临时物品'],
  'fixed-other-other': ['杂项', '其他资产', '备件'],
  'fixed-other-component': ['配件', '零件', '模块', '耗材件', '升级件', '替换件'],
};

export function fixedCategoryKeywordsFor(category: { id: string; note?: string }): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const word of parseCategoryKeywords(category.note)) {
    const key = word.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(word);
    }
  }
  for (const word of FIXED_CATEGORY_KEYWORDS[category.id] ?? []) {
    const key = word.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(word);
    }
  }
  return merged;
}

export function formatCategoryKeywordsPreview(
  keywords: readonly string[],
  limit = 6,
): { text: string; title: string } | null {
  if (!keywords.length) return null;
  const shown = keywords.slice(0, limit).join('、');
  const text = keywords.length > limit ? `${shown} 等 ${keywords.length} 个` : shown;
  return { text, title: keywords.join('、') };
}
