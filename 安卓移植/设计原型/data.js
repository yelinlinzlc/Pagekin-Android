/* 书童 Pagekin · Android 设计原型 — 演示数据（《灯塔》） */
(function () {
  const DRAFT_3 = [
    '雾是从海面上一层一层爬上来的。林岚把潮汐表压在值班室的窗台上，用铅笔圈出昨夜的那一格——钟声比往常早了一刻，潮水却没有任何变化。',
    '守塔人说，雾钟是三十年前装上的，从那以后只坏过一次。那一次，北堤外沉了一条船，船名至今没人能在档案里找到。',
    '她顺着螺旋楼梯往上走，每一级台阶都被海风磨得发亮。走到第七十三级，拐角的墙上有一道新刮的痕，像是有人用钥匙试过这里的砖。',
    '灯室的门没有锁。钟摆停在一个不自然的角度，钟绳末端系着一张折得很小的纸条，纸已经被雾气泡软，字迹还认得出：别在涨潮时敲钟。',
    '林岚把纸条夹进父亲的地图里。窗外，第一盏航标灯亮了，接着是第二盏、第三盏，一路亮到她从没去过的那片海湾。',
  ];
  const DRAFT_LEN = DRAFT_3.join('').length;

  // 修稿候选：3 段落，对应审稿意见
  const REVISIONS = [
    {
      id: 'r1', para: 1, title: '第 1 段 · 补一句潮汐表对照', source: '意见 1 · 连续性',
      note: '补一句潮汐表的对照，呼应第 1 章的“钟声早了一刻”。',
      original: '……钟声比往常早了一刻，潮水却没有任何变化。',
      revisedHtml: '……钟声比往常早了一刻，潮水却没有任何变化。<span class="hl-add">她翻回前一页，潮位一栏和昨夜分毫不差。</span>',
    },
    {
      id: 'r2', para: 3, title: '第 3 段 · 台阶数对齐设定', source: '文风一致性 · 修订',
      note: '与世界观设定里“灯塔共七十二级台阶”一致。',
      original: '……走到第<span class="hl-del">七十三</span>级，拐角的墙上有一道新刮的痕……',
      revisedHtml: '……走到第<span class="hl-add">七十二</span>级，拐角的墙上有一道新刮的痕……',
    },
    {
      id: 'r3', para: 5, title: '第 5 段 · 点明地图来历', source: '意见 2 · 连续性',
      note: '让“父亲”这条线第一次落到具体物件上。',
      original: '林岚把纸条夹进<span class="hl-del">父亲的地图</span>里。',
      revisedHtml: '林岚把纸条夹进<span class="hl-add">父亲留下的旧地图</span>里。',
    },
  ];

  // 审稿意见
  const FINDINGS = [
    {
      id: 'f1', tone: 'accent', tag: '连续性', level: '建议',
      text: '第 1 章提过“钟声比往常早了一刻”，这里写“潮水却没有任何变化”，两处之间少了一句对照。',
      quote: '钟声比往常早了一刻，潮水却没有任何变化。',
      advice: '建议补一句潮汐表上的记录', on: true,
    },
    {
      id: 'f2', tone: 'accent', tag: '连续性', level: '建议',
      text: '“父亲的地图”在作品里第一次出现，读者还不知道这份地图意味着什么。',
      quote: '林岚把纸条夹进父亲的地图里。',
      advice: '建议点明是父亲留下的旧地图', on: true,
    },
    {
      id: 'f3', tone: 'warn', tag: '节奏', level: '待核实',
      text: '第 4 段灯室内部只写了一句“门没有锁”。如果想让悬疑感更足，可以补一笔光线或气味。',
      quote: '灯室的门没有锁。',
      advice: '可选，不影响连贯性', on: false,
    },
  ];

  const REVIEW_SUMMARY = '线索推进清楚：雾钟、纸条、父亲的地图都落到了实处。有两处连续性可以再补一句，一处节奏可以斟酌。';

  // 章节蓝图
  const CHAPTERS = [
    { n: 1, title: '旧港', summary: '林岚回到北堤，接手父亲留下的灯塔。', goal: '交代林岚回到北堤的缘由，交出灯塔钥匙。', conflict: '林岚并不想留下；守塔人只肯把钥匙交给“老林家的人”。', hook: '值班室抽屉里有一本写满批注的旧潮汐表。', cast: ['林岚', '守塔人'], base: 'final' },
    { n: 2, title: '北堤', summary: '第一次巡塔，守塔人提到雾钟三十年前只坏过一次。', goal: '让读者熟悉灯塔结构与雾钟的规矩。', conflict: '林岚想检查雾钟，守塔人坚持“不到涨潮不能碰”。', hook: '北堤外那片水域，档案里找不到沉船记录。', cast: ['林岚', '守塔人'], base: 'final' },
    { n: 3, title: '雾钟', summary: '钟声比往常早了一刻，潮水却没有变化；纸条写着：别在涨潮时敲钟。', goal: '发现雾钟异常，拿到钟绳上的纸条。', conflict: '雾钟无人敲响却提前响了；守塔人含糊其辞。', hook: '纸条上写着：别在涨潮时敲钟。', cast: ['林岚', '守塔人'], base: 'todo' },
    { n: 4, title: '守塔人', summary: '守塔人说出三十年前沉船的名字。', goal: '从守塔人口中问出沉船的名字。', conflict: '守塔人只肯说一半，条件是林岚不再上灯室。', hook: '沉船名单上有一个被墨水涂掉的名字。', cast: ['林岚', '守塔人'], base: 'todo' },
    { n: 5, title: '潮汐表', summary: '旧潮汐表里夹着一张 1996 年的剪报。', goal: '在潮汐表里找到父亲留下的记号。', conflict: '剪报上的日期与守塔人的说法对不上。', hook: '剪报背面写着同一句话：别在涨潮时敲钟。', cast: ['林岚'], base: 'todo' },
    { n: 6, title: '第二盏灯', summary: '北堤外的第二盏航标灯在雾里自己亮了。', goal: '追查第二盏灯为何提前点亮。', conflict: '配电箱的检修记录显示，那盏灯三天前就断电了。', hook: '灯亮的方向，正对着三十年前沉船的位置。', cast: ['林岚', '周砚'], base: 'todo' },
    { n: 7, title: '盐霜', summary: '周砚带来一份旧档案，纸页上全是盐霜。', goal: '让周砚把旧档案交给林岚。', conflict: '周砚想公开报道，林岚想先弄清父亲的角色。', hook: '档案最后一页的签名，是林岚父亲的名字。', cast: ['林岚', '周砚'], base: 'todo' },
    { n: 8, title: '沉船名录', summary: '名录里第七个名字被刮掉了。', goal: '查明被刮掉的名字。', conflict: '守塔人承认自己当年在场，却拒绝说出名字。', hook: '刮痕的笔画数，和林岚父亲的名字一样。', cast: ['林岚', '守塔人', '周砚'], base: 'todo' },
    { n: 9, title: '风暴前夜', summary: '风暴将至，灯塔收到一封没有署名的警告。', goal: '在风暴到来前决定是否敲钟。', conflict: '敲钟可能重演三十年前的沉船。', hook: '警告信的落款日期是明天。', cast: ['林岚', '守塔人'], base: 'todo' },
    { n: 10, title: '灯室', summary: '林岚独自进入灯室，钟摆第一次自己动了。', goal: '揭开灯室里钟摆的秘密。', conflict: '钟绳的另一端通向灯塔底座。', hook: '底座里有一间从未标在图纸上的储藏室。', cast: ['林岚'], base: 'todo' },
    { n: 11, title: '回声', summary: '储藏室里的录音带录下了父亲的声音。', goal: '听见父亲留下的完整留言。', conflict: '留言里的“别敲钟”与守塔人的说法完全相反。', hook: '录音带的最后一句是林岚的名字。', cast: ['林岚', '守塔人'], base: 'todo' },
    { n: 12, title: '归航', summary: '涨潮时，林岚做出了自己的选择。', goal: '收束雾钟、父亲与沉船三条线。', conflict: '守钟，还是敲钟。', hook: '回扣第 1 章：第一盏航标灯亮起。', cast: ['林岚', '守塔人', '周砚'], base: 'todo' },
  ];

  // 角色
  const CHARACTERS = [
    {
      id: 'linlan', name: '林岚', role: '主角 · 灯塔管理员', short: '林', tone: '', status: '现行',
      base: [
        ['身份', '灯塔管理员。三个月前还在省城做档案修复，因为父亲去世回到北堤。'],
        ['年龄', '29 岁'],
        ['外貌', '总穿一件洗得发白的深蓝防风外套，右手虎口有一道旧墨痕。'],
        ['说话方式', '话少，习惯先记下来再问；紧张时会摸口袋里的铅笔。'],
        ['人物弧光', '从“替父亲收拾遗物”到真正接过守塔人的责任，学会自己判断该不该敲钟。'],
      ],
      state: { at: '截至第 3 章', place: '北堤灯塔 · 灯室', mood: '警觉、克制', knows: ['雾钟比往常早一刻响起', '钟绳上的纸条：别在涨潮时敲钟', '守塔人说雾钟只坏过一次'] },
      relations: [
        ['守塔人 沈伯', '戒备中带着一点信任', '愿意听他把话说完，但没完全相信“三十年前只坏过一次”。'],
        ['周砚', '疏远', '旧友。离开省城后几乎没有联系，也不知道他为什么突然来北堤。'],
        ['林父', '怀念、未解', '留下的潮汐表和旧地图是她回到灯塔的理由。'],
      ],
      timeline: [
        { ch: 1, title: '旧港 · 回到北堤', text: '接过父亲留下的灯塔钥匙。状态：不情愿、疲惫。', quote: '林岚把行李箱立在值班室门口，没有马上进去。' },
        { ch: 2, title: '北堤 · 第一次巡塔', text: '关系：对守塔人“戒备”。掌握了灯塔结构与雾钟规矩。', quote: '“不到涨潮，别碰雾钟。”守塔人说完就把钥匙揣回了口袋。' },
        { ch: 3, title: '雾钟 · 钟声提前', text: '状态：警觉、克制。拿到纸条；对守塔人的信任略增。', quote: '别在涨潮时敲钟。', current: true },
      ],
      suggestions: [
        { id: 's1', text: '第 3 章定稿记录：对守塔人的信任从“戒备”变为“愿意听他说完”，关系标签建议更新为「谨慎的信任」。', source: '来源：第 3 章定稿' },
      ],
    },
    {
      id: 'keeper', name: '守塔人', role: '关键配角 · 前任助手', short: '沈', tone: 'avatar--moss',
      base: [
        ['身份', '沈伯，在北堤灯塔做了三十七年助手。'],
        ['年龄', '61 岁'],
        ['外貌', '手背常年沾着机油，左腿在潮湿天气会跛。'],
        ['说话方式', '慢，喜欢用“规矩”来解释一切。'],
        ['人物弧光', '从守着旧规矩的人，到承认自己也害怕真相。'],
      ],
      state: { at: '截至第 3 章', place: '北堤灯塔 · 值班室', mood: '回避、防备', knows: ['雾钟三十年前只坏过一次', '北堤外沉过一条船'] },
      relations: [
        ['林岚', '试探', '把钥匙交给“老林家的人”，但不愿提三十年前的事。'],
        ['林父', '旧友与愧疚', '当年沉船那晚，他和林父一起值班。'],
      ],
      timeline: [
        { ch: 1, title: '旧港 · 交出钥匙', text: '状态：克制。按约定把灯塔钥匙交给林岚。', quote: '“老林家的闺女，钥匙该给你。”' },
        { ch: 2, title: '北堤 · 定下规矩', text: '反复强调“不到涨潮不能碰雾钟”。', quote: '“规矩是规矩，你爸也守过。”' },
      ],
      suggestions: [],
    },
    {
      id: 'zhouyan', name: '周砚', role: '配角 · 旧友 / 记者', short: '周', tone: 'avatar--sand',
      base: [
        ['身份', '省城报社记者，林岚的旧友。'],
        ['年龄', '31 岁'],
        ['外貌', '总是背着一只磨破角的帆布包，包里有一台老相机。'],
        ['说话方式', '直接，问题多。'],
        ['人物弧光', '从“来追一个新闻”到愿意替林岚按下报道。'],
      ],
      state: { at: '截至第 3 章', place: '未登场', mood: '未知', knows: ['旧档案的线索'] },
      relations: [['林岚', '旧友 · 疏远', '离开省城后几乎没有联系。']],
      timeline: [],
      suggestions: [],
    },
    {
      id: 'father', name: '林父', role: '已故 · 前任灯塔管理员', short: '父', tone: 'avatar--ink',
      base: [
        ['身份', '林岚的父亲，前任灯塔管理员，三个月前去世。'],
        ['年龄', '享年 62 岁'],
        ['外貌', '旧照片里总穿一件灰色毛衣。'],
        ['说话方式', '留下的笔记比说过的话多。'],
        ['人物弧光', '（回忆线）读者从潮汐表和旧地图里拼出他当年做了什么选择。'],
      ],
      state: { at: '截至第 3 章', place: '回忆 / 遗物', mood: '—', knows: ['三十年前沉船那晚的值班记录'] },
      relations: [['林岚', '父女', '留给女儿的只有一座灯塔、一本潮汐表和一张旧地图。'], ['守塔人', '旧友', '当年一起值班。']],
      timeline: [
        { ch: 1, title: '旧港 · 遗物', text: '旧潮汐表与地图作为遗物出现。', quote: '抽屉里那本潮汐表，页角被翻得起了毛。' },
      ],
      suggestions: [],
    },
  ];

  // 剧情与伏笔
  const THREADS = [
    { id: 't1', kind: 'main', kindLabel: '主线', title: '雾钟为何提前敲响', desc: '从第 1 章“钟声早了一刻”开始，贯穿到第 12 章林岚的选择。', planted: 1, due: 3, status: 'due', badge: '到期', badgeTone: 'accent', note: '本章推进' },
    { id: 't2', kind: 'foreshadow', kindLabel: '伏笔', title: '钟绳上的纸条', desc: '纸条上写着“别在涨潮时敲钟”。', planted: 3, due: 3, status: 'due', badge: '本章埋设', badgeTone: 'warn', note: '回收待定' },
    { id: 't3', kind: 'sub', kindLabel: '支线', title: '父亲的地图', desc: '一张标着旧航道的海图，夹着纸条。', planted: 1, due: 4, status: 'assigned', badge: '第 4 章到期', badgeTone: 'neutral', note: '可提前推进' },
    { id: 't4', kind: 'foreshadow', kindLabel: '伏笔', title: '被墨水涂掉的名字', desc: '沉船名录里的第七个名字。', planted: 4, due: 8, status: 'planned', badge: '第 8 章回收', badgeTone: 'neutral', note: '未到期' },
    { id: 't5', kind: 'main', kindLabel: '主线', title: '守塔人的秘密', desc: '三十年前沉船那晚，他究竟看到了什么。', planted: 2, due: 8, status: 'overdue', badge: '逾期 1 章', badgeTone: 'danger', note: '建议本章推进' },
    { id: 't6', kind: 'sub', kindLabel: '支线', title: '周砚的报道', desc: '他想公开三十年前的沉船档案。', planted: 6, due: 11, status: 'planned', badge: '第 11 章', badgeTone: 'neutral', note: '未到期' },
  ];

  // 知识库文档
  const KB_DOCS = [
    { id: 'd1', name: '第 1 章 旧港', tag: '定稿', meta: '2,914 字 · 12 片段 · 已建索引', tone: 'final' },
    { id: 'd2', name: '第 2 章 北堤', tag: '定稿', meta: '3,120 字 · 13 片段 · 已建索引', tone: 'final' },
    { id: 'd3', name: '海岸灯塔志（节选）', tag: '参考资料', meta: '8,430 字 · 36 片段 · 已建索引', tone: 'ref' },
    { id: 'd4', name: '《雾港》拆书 · 第 1–12 章', tag: '拆书', meta: '42 片段 · 已建索引', tone: 'ref' },
    { id: 'd5', name: '北堤潮汐记录 1996', tag: '参考资料', meta: '1,760 字 · 9 片段 · 已建索引', tone: 'ref' },
  ];

  // 模型
  const MODELS = [
    { id: 'deepseek', logo: 'deepseek', mark: 'DS', name: 'DeepSeek V3.2', sub: 'OpenAI 兼容 · deepseek-chat · 64k 上下文', tags: ['默认模型', '写稿', '规划', '审稿', '修稿'], default: true },
    { id: 'claude', logo: 'anthropic', mark: 'C', name: 'Claude Sonnet 4.5', sub: 'Anthropic · 200k 上下文', tags: ['修稿'] },
    { id: 'ollama', logo: 'embed', mark: 'Q', name: 'Qwen3 32B', sub: '本地 Ollama · 局域网 192.168.1.20:11434', tags: ['离线备用'] },
  ];

  // 版本历史
  const VERSIONS = [
    { id: 'v1', name: '草稿 v1', meta: '今天 13:20 · 298 字 · 由 DeepSeek V3.2 生成', badge: '当前稿', tone: 'accent', current: true },
    { id: 'v2', name: '草稿 v0 · 手写开头', meta: '今天 12:48 · 96 字 · 手动编辑', badge: '历史', tone: 'neutral' },
    { id: 'v3', name: '被替换的定稿 · 第 2 章', meta: '昨天 22:16 · 3,088 字 · 只读', badge: '已被替换', tone: 'neutral', readonly: true },
  ];

  // 运行历史
  const RUN_HISTORY = [
    { title: '写稿 · 第 3 章 雾钟', sub: '今天 13:20 · 46 秒 · DeepSeek V3.2', cost: '1.2k', costLabel: 'tokens', tone: 'ok', icon: 'pen-line' },
    { title: '审稿 · 第 3 章 雾钟', sub: '今天 13:24 · 18 秒 · 3 条意见', cost: '860', costLabel: 'tokens', tone: 'ok', icon: 'list-checks' },
    { title: '定稿后处理 · 第 2 章 北堤', sub: '昨天 22:18 · 21 秒 · 3 步全部完成', cost: '1.4k', costLabel: 'tokens', tone: 'ok', icon: 'badge-check' },
    { title: '修稿 · 第 2 章 北堤', sub: '昨天 21:52 · 已取消 · 保留恢复卡片', cost: '320', costLabel: 'tokens', tone: 'cancel', icon: 'square' },
  ];

  window.PK_DATA = { DRAFT_3, DRAFT_LEN, REVISIONS, FINDINGS, REVIEW_SUMMARY, CHAPTERS, CHARACTERS, THREADS, KB_DOCS, MODELS, VERSIONS, RUN_HISTORY };
})();
