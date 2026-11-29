import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import {
    GUILD_ID,
    HISTORY,
    MIN_SCORE,
    PERM_EXILE_CHANNEL,
    REVOKE_CHANNEL,
    TEMP_EXILE_CHANNEL,
    buildReport,
    exileCheck,
    grammarObs,
    parseCommand,
    rankIndex,
    type Msg,
    type Row,
} from './core'

/**
 * /rec aux:<nome|não> obs:<texto> [CI] nick 7
 * Intercepta o envio (como /jjs e /pro): não envia nada; o relatório aparece
 * numa mensagem só sua (efêmera), pronta para copiar e reenviar.
 */

type Any = any

export default plugin({
    start({ cleanup, logger }) {
        const log = (m: string) => logger.log(`[rec] ${m}`)

        const mods: Record<string, Promise<Any>> = {}
        const lazy = (name: string, filter: Any, timeoutMs = 15000): Promise<Any> => {
            if (!mods[name]) {
                mods[name] = new Promise(resolve => {
                    const t = setTimeout(() => resolve(null), timeoutMs)
                    cleanup(
                        getModules(filter, (m: Any) => {
                            clearTimeout(t)
                            resolve(m)
                        }),
                    )
                })
            }
            return mods[name]
        }
        const Rest = () => lazy('rest', withProps<Any>('getAPIBaseURL', 'get'))
        const Users = () => lazy('users', withProps<Any>('getCurrentUser', 'getUser'))
        const Members = () => lazy('members', withProps<Any>('getMember', 'getNick'))
        const Guilds = () => lazy('guilds', withProps<Any>('getGuild', 'getRoles'))
        const Bot = () => lazy('bot', withProps<Any>('sendBotMessage'), 4000)
        void Rest()
        void Users()
        void Members()
        void Guilds()
        void Bot()

        let MessageActions: Any = null
        async function ephemeral(channelId: string, content: string) {
            const bot = await Bot()
            if (bot?.sendBotMessage) return bot.sendBotMessage(channelId, content)
            if (!MessageActions?.receiveMessage) return log('sem sendBotMessage/receiveMessage')
            const id = ((BigInt(Date.now()) - BigInt(1420070400000)) << BigInt(22)).toString()
            MessageActions.receiveMessage(channelId, {
                id,
                type: 0,
                content,
                channel_id: channelId,
                author: { id: '1', username: 'Relatório', discriminator: '0000', avatar: null, bot: true },
                attachments: [],
                embeds: [],
                mentions: [],
                mention_roles: [],
                pinned: false,
                mention_everyone: false,
                tts: false,
                timestamp: new Date().toISOString(),
                edited_timestamp: null,
                flags: 64,
                components: [],
            })
        }

        async function dget(url: string, query?: Record<string, unknown>): Promise<Any> {
            const rest = await Rest()
            if (!rest) throw new Error('módulo REST do Discord não encontrado')
            const r = await rest.get({ url, query })
            return r?.body ?? r
        }

        async function fetchChannel(channelId: string): Promise<Msg[]> {
            const out: Msg[] = []
            let before: string | undefined
            while (out.length < HISTORY) {
                let page: Any = await dget(`/channels/${channelId}/messages`, {
                    limit: 100,
                    ...(before ? { before } : {}),
                })
                if (typeof page === 'string') page = JSON.parse(page)
                if (!Array.isArray(page)) {
                    throw new Error(`resposta inesperada do Discord: ${JSON.stringify(page).slice(0, 150)}`)
                }
                if (!page.length) break
                for (const m of page) {
                    const emb = (m.embeds ?? [])
                        .map((e: Any) => [e.title, e.description, ...(e.fields ?? []).map((f: Any) => `${f.name}: ${f.value}`)].join('\n'))
                        .join('\n')
                    out.push({ content: `${m.content ?? ''}\n${emb}`, timestamp: Date.parse(m.timestamp) })
                }
                before = page[page.length - 1].id
                if (page.length < 100) break
            }
            return out.slice(0, HISTORY)
        }

        async function currentUserId(): Promise<string> {
            const id = (await Users())?.getCurrentUser?.()?.id
            if (id) return id
            return (await dget('/users/@me')).id
        }

        async function instructorRole(userId: string): Promise<string | null> {
            let roleIds: string[] | undefined = (await Members())?.getMember?.(GUILD_ID, userId)?.roles
            if (!roleIds) {
                try {
                    const p = await dget(`/users/${userId}/profile`, { with_mutual_guilds: false, guild_id: GUILD_ID })
                    roleIds = p?.guild_member?.roles
                } catch {}
            }
            if (!roleIds?.length) return null
            let roles: Record<string, Any> | undefined = (await Guilds())?.getRoles?.(GUILD_ID)
            if (!roles) {
                try {
                    const list: Any[] = await dget(`/guilds/${GUILD_ID}/roles`)
                    roles = Object.fromEntries(list.map(r => [r.id, r]))
                } catch {}
            }
            if (!roles) return null
            let best: { idx: number; name: string } | null = null
            for (const rid of roleIds) {
                const name: string | undefined = roles[rid]?.name
                if (!name) continue
                const tag = name.match(/\[([A-Za-z]+(?:-[A-Za-z]+)*)\]/)?.[1]
                const idx = tag ? rankIndex(tag) : -1
                if (idx >= 0 && (!best || idx > best.idx)) best = { idx, name: name.trim().replace(/\.$/, '') }
            }
            return best?.name ?? null
        }

        let rodando = false

        async function executar(channelId: string, text: string) {
            if (rodando) return ephemeral(channelId, '⏳ Já tem um relatório sendo gerado, aguarde.')
            rodando = true
            try {
                const cmd = parseCommand(text)
                if ('error' in cmd) return await ephemeral(channelId, `⚠️ ${cmd.error}`)
                await ephemeral(channelId, '⏳ Verificando exílios, gerando o relatório…')

                const now = Date.now()
                const notes: string[] = []
                const multi = cmd.participants.length > 1
                const grammar = grammarObs(cmd.obs)
                const reasons: string[] = [] // viram observações

                const candidates = cmd.participants.filter(p => p.score >= MIN_SCORE)
                const failed = new Map<string, string[]>() // nick -> motivos

                if (grammar) {
                    for (const p of candidates) failed.set(p.nick, ['reprovado por gramática'])
                } else if (candidates.length) {
                    try {
                        const [temp, perm, revs] = await Promise.all([
                            fetchChannel(TEMP_EXILE_CHANNEL),
                            fetchChannel(PERM_EXILE_CHANNEL),
                            fetchChannel(REVOKE_CHANNEL),
                        ])
                        for (const p of candidates) {
                            const r = exileCheck(p.nick, temp, perm, revs, now)
                            notes.push(...r.notes)
                            if (r.reasons.length) failed.set(p.nick, r.reasons.map(x => `reprovado: ${x}`))
                        }
                    } catch (e) {
                        notes.push(`Falha ao ler os canais de exílio (${String(e)}) — NÃO verifiquei exílios, confira manualmente.`)
                    }
                }

                const rows: Row[] = cmd.participants.map(p => ({
                    p,
                    approved: p.score >= MIN_SCORE && !failed.has(p.nick),
                }))

                // observações: texto do oficial (ou gramática) + motivos automáticos
                const parts: string[] = []
                if (grammar) parts.push('reprovado por gramática.')
                else if (cmd.obs) parts.push(cmd.obs)
                if (!grammar) {
                    for (const [nick, rs] of failed) {
                        const txt = rs.join('; ')
                        parts.push(`${multi ? `${nick}: ` : ''}${txt.charAt(0).toUpperCase()}${txt.slice(1)}.`)
                    }
                } else if (multi) {
                    // gramática vale para todos os que passariam; já está dito acima
                }
                reasons.push(...parts)

                const officerId = await currentUserId()
                const instructor = await instructorRole(officerId).catch(() => null)
                if (!instructor) notes.push('Não achei seu cargo da hierarquia no servidor — "Patente do instrutor" ficou n/a.')

                const report = buildReport({
                    officerId,
                    aux: cmd.aux,
                    instructor,
                    rows,
                    obs: reasons.length ? reasons.join(' ') : 'n/a.',
                    now,
                })
                if (notes.length) await ephemeral(channelId, `⚠️ **Avisos**\n${notes.map(w => `• ${w}`).join('\n')}`)
                await ephemeral(channelId, report)
            } catch (e) {
                log(`erro: ${String(e)}`)
                await ephemeral(channelId, `❌ Erro ao gerar o relatório: ${String(e)}`)
            } finally {
                rodando = false
            }
        }

        cleanup(
            getModules(withProps<{ sendMessage: Any }>('sendMessage', 'receiveMessage'), (Actions: Any) => {
                MessageActions = Actions
                cleanup(
                    instead(Actions, 'sendMessage', (args: Any[], original: Any) => {
                        const [canal, mensagem, ...rest] = args
                        const conteudo: unknown = mensagem?.content
                        if (typeof conteudo !== 'string' || !/^\s*\/rec(\s|$)/i.test(conteudo)) {
                            return original(canal, mensagem, ...rest)
                        }
                        void executar(canal, conteudo)
                        return Promise.resolve()
                    }),
                )
            }),
        )
    },
})
              
