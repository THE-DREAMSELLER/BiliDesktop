/**
 * 充电（upower / elec）相关接口。
 *
 * 为什么单独一个文件：充电涉及「B 币余额」「订单轮询」「包月 vs 自定义」
 * 三套流程，塞进 extras.ts 会让那个文件更难维护。
 *
 * 接口来源：B 站 web 端充电面板（api.bilibili.com/x/ugcpay/...）。
 * 这些接口未在官方文档公开，但 web 端一直在用，实测有效。
 */

import { BiliApiError, request } from './http'
import { getCsrfToken } from './user'

/** B 币充电（自定义金额，一次付清）的返回 */
export interface ElecPayResult {
  /** 订单号（用于查状态、加留言） */
  orderNo: string
  /** 充电的贝壳/B币数量 */
  bpNum: number
  /** 状态：4 = 成功 */
  status: number
  /** 服务端附带的提示（余额不足等会写在这里） */
  msg: string
}

/**
 * B 币余额查询。
 *
 * 实测结论：B 站**没有公开**的 B 币余额 HTTP 接口。
 * `/x/ugcpay/web/v2/asset/balance` 等候选路径全部 404，
 * 余额只在网页端充电面板的私有接口里返回（随页面渲染注入）。
 *
 * 所以这里返回 `number | null`：
 *   - 查得到 → 返回数字，界面显示「B 币余额：N」
 *   - 查不到 → 返回 null，界面显示「余额需到 B 站查看」，
 *     但不阻断充电流程 —— 余额不足时服务端会在支付那一步报错，
 *     那时再把错误展示给用户。
 *
 * 不能因为查不到余额就让用户无法充电。
 */
export async function getBcoinBalance(): Promise<number | null> {
  const CANDIDATES = [
    '/x/ugcpay/web/v2/asset/balance',
    '/x/ugcpay/web/v1/asset/balance',
    '/x/ugcpay/asset/balance'
  ]
  for (const path of CANDIDATES) {
    try {
      const data = await request<{ bp?: number; bcoin?: number; balance?: number }>(
        path,
        {},
        { method: 'GET' }
      )
      const n = data.bp ?? data.bcoin ?? data.balance
      if (typeof n === 'number' && Number.isFinite(n)) return n
    } catch {
      /* 这个路径不行，试下一个 */
    }
  }
  return null
}

/**
 * 用 B 币给 UP 主充电。
 *
 * @param upMid  目标 UP 主 mid
 * @param bpNum  充电数量（B 站限制 2~9999）
 * @param aid    可选。传了就是「视频充电」，不传是「空间充电」
 */
export async function chargeWithBcoin(
  upMid: number,
  bpNum: number,
  aid?: number
): Promise<ElecPayResult> {
  const csrf = await getCsrfToken()

  // B 站限制：2 ~ 9999
  if (bpNum < 2 || bpNum > 9999) {
    throw new BiliApiError(-400, `充电数量需在 2~9999 之间（当前 ${bpNum}）`)
  }

  const data = await request<{
    order_no?: string
    bp_num?: number | string
    status?: number
    msg?: string
  }>(
    '/x/ugcpay/trade/elec/pay/quick',
    {},
    {
      method: 'POST',
      body: {
        elec_num: bpNum,
        up_mid: upMid,
        // 视频充电传 archive + aid，空间充电传 up + upMid
        otype: aid ? 'archive' : 'up',
        oid: aid ?? upMid,
        csrf
      }
    }
  )

  const status = data.status ?? 0
  const msg = data.msg ?? ''

  /* status === 4 是成功。其他值多半是失败（余额不足等），
   * 但接口本身仍返回 code 0 —— 必须检查 status，
   * 否则会把「余额不足」当成充电成功。 */
  if (status !== 4) {
    throw new BiliApiError(-400, msg || '充电失败，请检查 B 币余额')
  }

  return {
    orderNo: data.order_no ?? '',
    bpNum: Number(data.bp_num ?? bpNum),
    status,
    msg
  }
}

/** 查询充电订单状态（支付可能有延迟，用于轮询确认） */
export async function getElecPayStatus(orderNo: string): Promise<number> {
  const data = await request<{ status?: number }>(
    '/x/ugcpay/trade/elec/pay/order/status',
    { order_no: orderNo },
    { method: 'GET' }
  )
  return data.status ?? 0
}

/**
 * 查询当前用户对某个 UP 主的充电关系。
 *
 * 用于判断「是否已经包月充电」——已充电的用户不该再看到充电引导。
 */
export async function getChargeRelation(upMid: number): Promise<{
  /** 是否处于包月充电状态 */
  charging: boolean
  /** 档位代码，0 表示未充电 */
  privilegeType: number
  /** 已充电天数（部分档位有） */
  dayCount?: number
}> {
  try {
    const data = await request<{
      privilege_type?: number
      upower_rank?: { day_count?: number }
    }>('/x/upower/charge/follow/info', { up_mid: upMid }, { method: 'GET' })
    const privilegeType = data.privilege_type ?? 0
    return {
      charging: privilegeType > 0,
      privilegeType,
      dayCount: data.upower_rank?.day_count
    }
  } catch {
    /* 接口失败时不阻断流程，当作「未充电」处理 */
    return { charging: false, privilegeType: 0 }
  }
}
