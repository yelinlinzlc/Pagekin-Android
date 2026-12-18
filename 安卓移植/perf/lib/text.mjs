// Deterministic synthetic Chinese book generator (fixed PRNG seed; reproducible across runs).

export function mulberry32(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashSeed(base, salt) {
  let h = (base ^ 0x9e3779b9) >>> 0
  for (let i = 0; i < salt.length; i += 1) h = Math.imul(h ^ salt.charCodeAt(i), 16777619) >>> 0
  return h >>> 0
}

// Word bank: common Chinese novel vocabulary. Every word is >= 2 Han characters so the bigram
// full-text index (knowledgeTerms) finds real terms when a word appears in the generated text.
export const WORD_BANK = [
  '雪夜', '青石', '铜镜', '药铺', '灯火', '风声', '少年', '旧案', '渡口', '账本',
  '长街', '山门', '雨声', '石阶', '灯笼', '江面', '渡船', '银两', '茶香', '木门',
  '回廊', '青瓦', '月光', '井沿', '钟楼', '雾气', '古城', '衣袖', '碎银', '脚步',
  '药方', '油灯', '窗棂', '更夫', '梆子', '夜风', '碎雪', '屋檐', '柜台', '巷口',
  '门板', '枯井', '白衣', '烛影', '书案', '信笺', '墨迹', '印章', '铜钥匙', '铁锁',
  '祠堂', '族谱', '客栈', '酒旗', '茶肆', '码头', '货船', '商队', '马车', '尘土',
  '竹林', '松涛', '溪水', '石桥', '古庙', '残碑', '香炉', '钟声', '晨雾', '晚霞',
  '秋雨', '春寒', '冬霜', '夏蝉', '夏夜', '星河', '云层', '远山', '孤城', '边关',
  '驿站', '烽火', '战马', '铁甲', '长剑', '短刀', '箭雨', '旌旗', '擂台', '比武',
  '师兄', '师妹', '师父', '掌柜', '船夫', '老人', '少女', '书生', '剑客', '侠客',
  '郎中', '画师', '琴师', '棋局', '残局', '药童', '伙计', '管家', '夫人', '公子',
  '沈青', '陆沉', '顾雪', '苏晚', '林渡', '阿照', '林澜', '周砚', '谢云', '白芷',
  '秘密', '约定', '誓言', '真相', '线索', '证据', '疑点', '谜团', '陷阱', '埋伏',
  '追逐', '逃亡', '藏身', '反击', '决断', '试探', '交锋', '和解', '背叛', '守护',
  '沉默', '叹息', '低语', '笑声', '泪水', '心跳', '呼吸', '目光', '背影', '手掌',
  '风起', '雪落', '雨停', '云散', '月明', '星沉', '潮生', '潮落', '花谢', '叶落',
  '琴声', '笛声', '鼓声', '马蹄', '水声', '鸟鸣', '犬吠', '人声', '回声', '雷声',
]

export const SMALL_WORDS = ['的', '了', '在', '是', '他', '她', '又', '便', '却', '也', '不', '这', '那', '里', '中', '上', '下', '着', '过', '向']

export function countDraftUnits(text) {
  const normalized = text.normalize('NFC')
  const han = normalized.match(/\p{Script=Han}/gu)?.length ?? 0
  const withoutHan = normalized.replace(/\p{Script=Han}/gu, ' ')
  const words = withoutHan.match(/\p{L}[\p{L}\p{M}]*(?:['’\p{L}[\p{L}\p{M}]*)*/gu)?.length ?? 0
  const otherVisibleCodePoints = [...withoutHan
    .replace(/\p{L}[\p{L}\p{M}]*(?:['’\p{L}[\p{L}\p{M}]*)*/gu, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')].length
  return han + words + otherVisibleCodePoints
}

/**
 * Generates deterministic Chinese prose of at least `targetChars` code points (trimmed to exactly
 * `targetChars` where possible). Paragraphs are separated by blank lines, sentences end with 。！？，.
 */
export function generateChineseText(seed, targetChars, options = {}) {
  const rng = mulberry32(seed)
  const bank = options.wordBank ?? WORD_BANK
  const paragraphs = []
  let total = 0
  for (let p = 0; total < targetChars; p += 1) {
    const sentences = []
    const sentenceCount = 3 + Math.floor(rng() * 4)
    for (let s = 0; s < sentenceCount; s += 1) {
      const parts = []
      const clauseWords = 2 + Math.floor(rng() * 3)
      for (let c = 0; c < clauseWords; c += 1) {
        const word = bank[Math.floor(rng() * bank.length)]
        parts.push(word)
        if (rng() < 0.35) parts.push(SMALL_WORDS[Math.floor(rng() * SMALL_WORDS.length)])
        if (rng() < 0.25) parts.push('、')
      }
      let sentence = parts.join('')
      sentence = sentence.replace(/、+$/, '')
      const ending = rng() < 0.12 ? '？' : rng() < 0.1 ? '！' : '。'
      sentences.push(sentence + ending)
    }
    const paragraph = sentences.join('')
    paragraphs.push(paragraph)
    total += paragraph.length + 2
  }
  let text = paragraphs.join('\n\n')
  if (text.length > targetChars) {
    // Trim at a sentence/paragraph boundary near target to keep natural punctuation.
    let cut = targetChars
    while (cut > Math.floor(targetChars * 0.92) && !'。！？\n'.includes(text[cut - 1])) cut -= 1
    text = text.slice(0, cut).replace(/[，、]+$/, '。')
  }
  // Mirror sanitizeDraftText (draft-visible-v3): trimmed, paragraphs joined by exactly one blank line.
  text = text.trim().replace(/\n{3,}/g, '\n\n')
  return text
}

const SURNAMES = ['沈', '陆', '顾', '苏', '林', '周', '谢', '白', '江', '宋', '程', '叶', '秦', '许', '韩', '温', '裴', '洛', '岑', '闻', '贺', '孟', '邵', '姜', '严', '傅', '阮', '薛', '纪', '常', '万', '侯', '雷', '贺', '倪', '汤', '滕', '殷', '罗', '毕', '郝', '邬', '安', '乐', '于', '时', '傅', '皮', '卞', '齐', '康']
const GIVEN = ['青', '沉', '雪', '晚', '渡', '照', '澜', '砚', '云', '芷', '舟', '辞', '安', '宁', '远', '川', '之', '遥', '书', '意', '寒', '松', '月', '明', '清', '和', '微', '岚', '初', '南', '北', '望', '知', '行', '言', '默', '昭', '晏', '怀', '瑾']
const TRAITS = ['沉静', '果决', '谨慎', '外向', '寡言', '机敏', '固执', '温和', '冷淡', '爽朗']

export function makeCharacter(idx) {
  const surname = SURNAMES[idx % SURNAMES.length]
  const given = GIVEN[(idx * 7 + 3) % GIVEN.length] + (idx >= 20 ? GIVEN[(idx * 3 + 11) % GIVEN.length] : '')
  const role = idx === 0 ? 'protagonist' : idx === 1 || idx === 2 ? 'antagonist' : idx < 10 ? 'supporting' : idx % 4 === 0 ? 'minor' : 'supporting'
  const uuidHex = (idx + 1).toString(16).padStart(12, '0')
  return {
    characterId: `draft:11111111-1111-4111-8111-${uuidHex}`,
    name: `${surname}${given}`,
    role,
    gender: idx % 2 === 0 ? '男' : '女',
    age: String(16 + (idx * 5) % 40),
    appearance: `${['青衫', '白衣', '玄衣', '淡黄裙', '灰袍'][idx % 5]}，${['眉眼清亮', '身形清瘦', '面容冷峻', '神色温和'][idx % 4]}`,
    personality: TRAITS[idx % TRAITS.length],
    background: `${WORD_BANK[(idx * 3) % WORD_BANK.length]}出身，早年经历${WORD_BANK[(idx * 5 + 1) % WORD_BANK.length]}变故`,
    abilities: `${WORD_BANK[(idx * 7 + 2) % WORD_BANK.length]}与${WORD_BANK[(idx * 11 + 4) % WORD_BANK.length]}见长`,
    motivation: `查明${WORD_BANK[(idx * 13 + 5) % WORD_BANK.length]}背后的真相`,
    relationships: [],
    arc: `从${TRAITS[(idx + 1) % TRAITS.length]}走向${TRAITS[(idx + 3) % TRAITS.length]}`,
    notes: `合成角色 #${idx + 1}`,
  }
}

export function makeBlueprint(chapterNumber, seed) {
  const rng = mulberry32(seed)
  const i0 = Math.floor(rng() * WORD_BANK.length)
  const a = WORD_BANK[i0]
  const b = WORD_BANK[(i0 + 7) % WORD_BANK.length]
  const c = WORD_BANK[(i0 + 13) % WORD_BANK.length]
  const pov = makeCharacter(Math.floor(rng() * 10))
  return {
    chapterNumber,
    title: `第${chapterNumber}章 ${a}${b}`,
    role: chapterNumber === 1 ? '开篇' : chapterNumber % 50 === 0 ? '卷末' : chapterNumber % 10 === 0 ? '转折' : '推进',
    purpose: `推进${a}线索，铺垫${c}冲突`,
    keyEvents: `${a}引发${b}，主角在${c}处发现新的线索`,
    characters: [pov.name, makeCharacter(Math.floor(rng() * 10) + 1).name],
    suspenseHook: `${a}背后还藏着${c}的秘密`,
    userGuidance: chapterNumber % 3 === 0 ? '克制留白，突出氛围' : '',
    notes: '',
    notesUpdatedAt: '',
    startState: `承接${a}`,
    endState: `留下${c}悬念`,
    mustAvoid: '不要提前揭晓真相',
    povCharacter: pov.name,
  }
}

// Query fixtures for KB benchmarks (all Chinese).
export const FTS_HIT_QUERIES = ['铜镜旧案', '雪夜灯火', '渡口账本', '青石药铺', '雨声石阶', '少年长剑']
export const FTS_MISS_QUERIES = ['量子芯片', '火箭发射', '股票市场', '冰川时代']
export const SEMANTIC_CANDIDATES = ['镜灯', '雪铜', '铺少', '渡竹', '账剑', '青渡', '灯案', '雨钟']
