const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 测多个不同时长的视频，找出 index 长度 vs 有效格子的规律
const videos = [
  { bvid: 'BV1SkCczyE6z', cid: 44278022161, dur: 105 },
]

;(async () => {
  for (const v of videos) {
    const url = `https://api.bilibili.com/x/player/videoshot?bvid=${v.bvid}&cid=${v.cid}&index=1`
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' } })
    const j = await res.json()
    const d = j.data
    console.log(`视频 ${v.bvid} (${v.dur}秒)`)
    console.log('  index:', JSON.stringify(d.index))
    console.log('  index.length:', d.index.length)
    console.log('  格子数:', d.img_x_len * d.img_y_len)
    console.log('  image数:', d.image.length)
    console.log('')
    console.log('  假设 index[i] = 第 i 格时间点:')
    console.log('    理论需要格子数 = ceil(时长/间隔) =', Math.ceil(v.dur / 5), '（间隔5秒）')
    console.log('    index 实际长度 =', d.index.length)
    console.log('')
    console.log('  假设有效格子 = index.length - 2:')
    console.log('    =', d.index.length - 2, '格，覆盖 0 ~', d.index[d.index.length - 3], '秒')
    console.log('')
    // 验证：index 里有多少个不同值
    const uniq = [...new Set(d.index)]
    console.log('  index 去重:', uniq.length, '个不同值')
    console.log('  前3项:', d.index.slice(0,3), ' 是否重复0?', d.index[0] === d.index[1])
  }
})()
