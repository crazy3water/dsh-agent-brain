/**
 * The plugin's strings.
 *
 * The brain is a personal tool for one person, so the interface is Chinese
 * with an English mirror in the same line where it matters. A dictionary
 * keeps the components free of prose.
 */

/** The dictionary. */
const DICTIONARY: Record<string, string> = {
  'tab.title': '大脑',
  'tab.guide': '大脑',
  'tab.guide.description': '管理你的大脑：身份文件、会话绑定与注入账本。',

  'pill.none': '未绑定',
  'pill.aria': '大脑：{name}。点击打开大脑管理器。',
  'pill.hint': '本会话绑定的大脑。换大脑需要新建会话。',

  'panel.new': '新建大脑',
  'panel.name': '名字',
  'panel.description': '一句话说明',
  'panel.nameHint': '例如：写作助手',
  'panel.empty': '还没有大脑。新建一个，它会成为一个独立的 git 目录。',
  'panel.action.create': '创建',
  'panel.action.cancel': '取消',
  'panel.action.newSession': '用此大脑新建会话',
  'panel.action.edit': '编辑 BRAIN.md',
  'panel.action.save': '保存',
  'panel.action.unbind': '解除当前会话绑定',
  'panel.action.close': '关闭',
  'panel.action.retry': '重试',
  'panel.editor': '编辑大脑文件',
  'panel.editorHint': '这是大脑的宪法。保存即一次 git 提交；改动从下一个会话生效。',
  'panel.path': '目录',
  'panel.git': 'git',
  'panel.gitYes': '已入库',
  'panel.gitNo': '未入库',
  'panel.audit': '账本',
  'panel.auditEmpty': '还没有记录。',
  'panel.bound': '已绑定',
  'panel.boundNone': '未绑定',
  'panel.current': '当前会话',
  'panel.health': '{count} 个大脑 / {state}',
  'panel.health.ok': '宿主在线',
  'panel.health.off': '宿主未加载',
  'panel.health.error': '有错误',
  'panel.error.noSessionService': '当前会话服务不可用，无法新建会话。',
  'panel.confirm.unbind': '解除本会话与大脑的绑定？本会话之后不再注入大脑。',
  'panel.created': '大脑已创建：{name}',
  'panel.sessionCreated': '已用「{name}」新建会话。',

  'audit.brain.created': '大脑创建',
  'audit.brain.updated': '大脑文件更新',
  'audit.session.bound': '会话绑定',
  'audit.session.unbound': '会话解绑',
  'audit.inject': '注入',
  'audit.guard.block': '写入拦截',
}

/**
 * Translate one key.
 *
 * @param key - the dictionary key.
 * @param vars - values for `{name}` placeholders.
 */
export function translate(key: string, vars: Record<string, string | number> = {}): string {
  const template = DICTIONARY[key] ?? key
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name]
    return value === undefined ? match : String(value)
  })
}
