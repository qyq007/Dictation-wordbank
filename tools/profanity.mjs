/**
 * 脏话过滤（很轻量，只挡明显的不雅词）
 * ---------------------------------------------------------------
 * 文件名、词库名、简介、目录名都要过一遍；词条本身不管
 * （英语词表里出现 shit 这类词是正常的，别把正常教学词挡了）。
 *
 * 判断方式：
 *   · 中文：去掉空格、点、下划线、短横线后按「包含」判断，
 *     所以「傻 逼」「傻_逼」也能挡住；
 *   · 英文：按单词边界判断，fuck 不会误伤 fuckery，但 fucking 单独列了。
 */

const CN_TERMS = [
  '傻逼', '傻b', '傻批', '煞笔', '沙比', '二逼', '二b',
  '妈逼', '妈b', '你妈的', '你妈逼', '他妈的', '尼玛', '草泥马',
  '操你', '草你', '日你妈', '狗日', '狗娘养', '干死', '操死', '死全家',
  '贱人', '贱货', '婊子', '杂种', '畜生', '王八蛋', '混蛋', '卧槽',
  '智障', '脑残', '白痴', '神经病', '屁眼', '屎'
];

const EN_TERMS = [
  'fuck', 'fucking', 'fucked', 'fucker', 'motherfucker',
  'shit', 'shitty', 'bullshit', 'bitch', 'bastard',
  'asshole', 'arsehole', 'dickhead', 'cunt', 'whore', 'slut',
  'nigger', 'nigga', 'faggot', 'retard'
];

const SEPARATORS = /[\s._\-·•*]+/g;

/**
 * 找出第一个命中的不雅词，没命中返回空串。
 * @param {string} raw
 * @returns {string}
 */
export function findProfanity(raw) {
  const text = String(raw == null ? '' : raw).toLowerCase();
  if (!text) return '';

  const squeezed = text.replace(SEPARATORS, '');
  for (const term of CN_TERMS) {
    if (squeezed.includes(term)) return term;
  }

  const spaced = text.replace(SEPARATORS, ' ');
  for (const term of EN_TERMS) {
    // 允许常见词尾：shits / shitted / shitting 都算
    if (new RegExp('(^|[^a-z])' + term + '(?:s|es|ed|ing|ting|er|ers|y)?([^a-z]|$)').test(spaced)) return term;
  }

  return '';
}

/** 只是想知道有没有，不关心是哪个词。 */
export function hasProfanity(raw) {
  return findProfanity(raw) !== '';
}

/** 给网页版内嵌用的词表（保持和这里一致，改完记得两边都改）。 */
export const WORD_LISTS = { cn: CN_TERMS, en: EN_TERMS };
