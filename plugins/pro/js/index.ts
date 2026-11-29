import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import {
    GUILD_ID,
    HISTORY,
    MIN_SCORE,
    PROMO_CHANNEL,
    RANKS,
    REVOKE_CHANNEL,
    VIP_GAMEPASS,
    buildReport,
    cdpStatus,
    fmtDate,
    fmtTime,
    findOldNick,
    findPromotion,
    mentionInfo,
    nextRank,
    parseCommand,
    rankIndex,
    type Msg,
    type Row,
} from './core'

/**
 * /pro aux:<nome|não> cdp:<sim> obs:<texto> [TSGT-T] nick 3 [SSGT-T] nick 7
 * Intercepta o envio (como o /jjs), NÃO envia a mensagem e mostra o relatório
 * numa mensagem só sua (efêmera), que dá pra copiar e reenviar.
 */

type Any = any

export default plugin({
    start({ cleanup, logger }) {
        const log = (m: string) => logger.log(`[pro] ${m}`)

        // ── módulos do app (carregam sob demanda) ──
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

        // pré-carrega
        void Rest()
        void Users()
        void Members()
        void Guilds()
        void Bot()

        // ── mensagem efêmera (só você vê) ──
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

        // ── REST do Discord ──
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
                    // embeds também contam (caso o relatório venha como embed)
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

        // ── Roblox ──
        async function robloxId(name: string): Promise<number | null> {
            const r = await fetch('https://users.roblox.com/v1/usernames/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ usernames: [name], excludeBannedUsers: false }),
            })
            if (!r.ok) return null
            const j = await r.json()
            return j?.data?.[0]?.id ?? null
        }

        /** true/false, ou null se não deu pra saber (inventário privado etc.) */
        async function ownsVip(id: number): Promise<boolean | null> {
            try {
                const r = await fetch(`https://inventory.roblox.com/v1/users/${id}/items/GamePass/${VIP_GAMEPASS}/is-owned`)
                if (r.ok) {
                    const j = await r.json()
                    if (typeof j === 'boolean') return j
                }
            } catch {}
            try {
                const r = await fetch(`https://inventory.roblox.com/v1/users/${id}/items/GamePass/${VIP_GAMEPASS}`)
                if (r.ok) {
                    const j = await r.json()
                    if (Array.isArray(j?.data)) return j.data.length > 0
                }
            } catch {}
            return null
        }

        // ── oficial / instrutor ──
        async function currentUserId(): Promise<string> {
            const users = await Users()
            const id = users?.getCurrentUser?.()?.id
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
                // casa pela sigla entre colchetes, ex.: [ACN-T]
                const tag = name.match(/\[([A-Za-z]+(?:-[A-Za-z]+)*)\]/)?.[1]
                const idx = tag ? rankIndex(tag) : -1
                if (idx >= 0 && (!best || idx > best.idx)) best = { idx, name: name.trim().replace(/\.$/, '') }
            }
            return best?.name ?? null
        }

        // ── fluxo principal ──
        let rodando = false

        async function executar(channelId: string, text: string) {
            if (rodando) return ephemeral(channelId, '⏳ Já tem um relatório sendo gerado, aguarde.')
            rodando = true
            try {
                const cmd = parseCommand(text)
                if ('error' in cmd) return await ephemeral(channelId, `⚠️ ${cmd.error}`)

                // valida patentes
                for (const p of cmd.participants) {
                    if (rankIndex(p.tag) < 0) return await ephemeral(channelId, `⚠️ Patente desconhecida: [${p.tag}] (${p.nick}).`)
                    if (p.score >= MIN_SCORE && !nextRank(p.tag)) {
                        return await ephemeral(
                            channelId,
                            `⚠️ [${p.tag}] (${p.nick}) não é promovido por treinamento (só por mérito/decisão do alto escalão).`,
                        )
                    }
                }

                await ephemeral(channelId, '⏳ Verificando CDP e VIP, gerando o relatório…')

                const now = Date.now()
                const warns: string[] = []
                const candidates = cmd.participants.filter(p => p.score >= MIN_SCORE)

                // VIP (Roblox) — só se for realmente precisar (cdp:sim já deixa todos em CDP)
                const vip = new Map<string, boolean>()
                if (!cmd.cdp) {
                    await Promise.all(
                        candidates.map(async p => {
                            try {
                                const id = await robloxId(p.nick)
                                if (id === null) {
                                    warns.push(`Roblox: usuário "${p.nick}" não encontrado — tratei como sem VIP.`)
                                    return vip.set(p.nick, false)
                                }
                                const own = await ownsVip(id)
                                if (own === null) warns.push(`Roblox: não consegui ver o inventário de "${p.nick}" (privado?) — tratei como sem VIP.`)
                                vip.set(p.nick, own === true)
                            } catch (e) {
                                warns.push(`Roblox: falha ao consultar "${p.nick}" (${String(e)}) — tratei como sem VIP.`)
                                vip.set(p.nick, false)
                            }
                        }),
                    )
                }

                // CDP — canais de promoções/revogações
                const rows: Row[] = []
                let promo: Msg[] | null = null
                let revoke: Msg[] | null = null

                for (const p of cmd.participants) {
                    const isCand = p.score >= MIN_SCORE
                    if (!isCand) {
                        rows.push({ p, approved: false, inCdp: false, vip: false })
                        continue
                    }
                    if (cmd.cdp) {
                        rows.push({ p, approved: false, inCdp: true, vip: false })
                        continue
                    }

                    let inCdp = false
                    const isVip = vip.get(p.nick) ?? false
                    const r = RANKS[rankIndex(p.tag)]
                    const needsCheck = r.d !== undefined // IN e Cadete não têm dias
                    if (needsCheck) {
                        try {
                            promo ??= await fetchChannel(PROMO_CHANNEL)
                            let nick = p.nick
                            let found = findPromotion(promo, nick)
                            // trocou de conta? segue a cadeia de revogações (nick atual -> antigo)
                            for (let hop = 0; !found && hop < 5; hop++) {
                                revoke ??= await fetchChannel(REVOKE_CHANNEL)
                                const old = findOldNick(revoke, nick)
                                if (!old) break
                                warns.push(`${p.nick}: conta anterior "${old}" (transferência de conta em revogações).`)
                                nick = old
                                found = findPromotion(promo, nick)
                            }
                            if (!found) {
                                warns.push(`${p.nick}: não achei promoção em promoções nem em revogações — tratei como FORA de CDP. Confira manualmente.`)
                                warns.push(`[diag] promoções: ${promo.length} msgs lidas; ${mentionInfo(promo, nick)}. revogações: ${revoke?.length ?? 'não lidas'}.`)
                            } else {
                                if (found.to && found.to !== p.tag) {
                                    warns.push(`${p.nick}: em promoções consta [${found.to}], mas você informou [${p.tag}].`)
                                }
                                const st = cdpStatus(p.tag, isVip, found.date, now)
                                inCdp = st.inCdp
                                if (st.inCdp && st.endsAt) {
                                    warns.push(`${p.nick}: em CDP até ${fmtDate(st.endsAt)} às ${fmtTime(st.endsAt)}${isVip ? ' (VIP)' : ''}.`)
                                }
                            }
                        } catch (e) {
                            warns.push(`${p.nick}: falha ao ler os canais (${String(e)}) — tratei como FORA de CDP. Confira manualmente.`)
                        }
                    }
                    rows.push({ p, approved: !inCdp, inCdp, vip: isVip, newTag: nextRank(p.tag)! })
                }

                // oficial + instrutor
                const officerId = await currentUserId()
                const instructor = await instructorRole(officerId).catch(() => null)
                if (!instructor) warns.push('Não achei seu cargo da hierarquia no servidor — "Patente do instrutor" ficou n/a.')

                const report = buildReport({ officerId, aux: cmd.aux, instructor, rows, obs: cmd.obs, now })
                if (warns.length) await ephemeral(channelId, `⚠️ **Avisos**\n${warns.map(w => `• ${w}`).join('\n')}`)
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
                        if (typeof conteudo !== 'string' || !/^\s*\/pro(\s|$)/i.test(conteudo)) {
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
