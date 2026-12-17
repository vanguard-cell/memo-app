// 엑셀 내보내기 (2026-12-17, 사용자: 시안을 보고 "엑셀 내보내기 넣어줘 보관메모는 빼고").
// 시트 셋: ① 업무대장(메모 1건 = 1줄) ② 진행 기록(기록 1줄 = 1줄) ③ 분야별 요약(①을 세는 수식).
// 보관 메모는 넣지 않는다 — 잠긴 보관함의 글이 엑셀엔 맨글자로 들어가기 때문. 지운 메모도 뺀다.
// 엑셀은 보여 주기·제출·인수인계용 사본이다 — 엑셀에서 고친 것은 앱으로 돌아오지 않는다.
// exceljs는 무거워서 누를 때만 불러온다(CLAUDE.md: 메인 번들에 넣지 말 것).
import { AREAS, AREA_LABEL } from './areas'
import { memoStatus, STATUS_LABEL } from './derive'
import { todayStr } from './parser'

// "2026-12-07" → 엑셀 날짜. UTC 자정으로 만든다 — 한국 시간 자정으로 만들면 엑셀엔 전날로 찍힌다.
function day(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '')
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null
}
const startOf = (m) => m.due || (m.period && m.period.start) || null
const endOf = (m) => (m.period && m.period.end && m.period.end !== startOf(m) ? m.period.end : null)
const DATE_FMT = 'yy"."mm"."dd' // 해가 섞여도 읽히게 (앱의 "26.12.17"과 같은 모양)
const ST_COLOR = { 완료: 'FF0F766E', 진행중: 'FF2563EB', 할일: 'FF6B7280' }
const AREA_NAMES = [...AREAS.map(([, name]) => name), '미분류']

// areaOf: store의 areaOf (루틴 회차는 루틴의 분야)
export async function exportXlsx(allMemos, areaOf) {
  const areaName = (m) => AREA_LABEL[areaOf(m)] || '미분류'
  const { default: ExcelJS } = await import('exceljs')
  const memos = allMemos
    .filter((m) => !m.deleted && !m.keep && !m.sealed)
    .slice()
    .sort((a, b) => {
      const x = startOf(a) || (a.createdAt || '').slice(0, 10)
      const y = startOf(b) || (b.createdAt || '').slice(0, 10)
      return x < y ? -1 : x > y ? 1 : 0
    })

  const wb = new ExcelJS.Workbook()
  const HEAD = {
    font: { bold: true, color: { argb: 'FF1F2937' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F3F5' } },
    alignment: { vertical: 'middle', horizontal: 'center' },
    border: { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } },
  }
  const LINE = { bottom: { style: 'hair', color: { argb: 'FFE5E7EB' } } }
  const center = { horizontal: 'center', vertical: 'top' }

  function sheet(name, cols, rows, title) {
    const ws = wb.addWorksheet(name, {
      views: [{ state: 'frozen', ySplit: title ? 4 : 1 }],
      // 인쇄하면 A4 가로 한 장 폭에 맞게
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    })
    if (title) {
      ws.addRow([title[0]]).font = { bold: true, size: 14 }
      ws.addRow([title[1]]).font = { color: { argb: 'FF6B7280' }, size: 10 }
      ws.addRow([])
    }
    ws.columns = cols.map(([, width]) => ({ width }))
    const h = ws.addRow(cols.map(([label]) => label))
    h.height = 22
    h.eachCell((c) => Object.assign(c, HEAD))
    for (const r of rows) {
      const row = ws.addRow(r)
      row.eachCell({ includeEmpty: true }, (c) => {
        c.border = LINE
        c.alignment = { vertical: 'top', wrapText: true }
      })
    }
    ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: cols.length } }
    return { ws, head: h.number }
  }

  // ① 업무대장
  const ledger = memos.map((m, i) => {
    const hist = m.history || []
    const last = hist[hist.length - 1]
    return [
      i + 1,
      areaName(m),
      m.title || '(제목 없음)',
      STATUS_LABEL[memoStatus(m)] || '',
      day(startOf(m)),
      day(endOf(m)),
      day(m.completedAt),
      m.result || '',
      m.amount ?? null,
      hist.length,
      last ? `${(last.date || '').slice(5).replace('-', '/')} ${last.text || ''}`.trim() : '',
      day(m.createdAt),
    ]
  })
  const today = todayStr()
  const L = sheet(
    '업무대장',
    [['번호', 6], ['분야', 11], ['제목', 32], ['상태', 8], ['일정', 10], ['끝나는 날', 10], ['완료일', 10],
      ['결과', 28], ['금액', 12], ['기록', 6], ['마지막 기록', 28], ['작성일', 10]],
    ledger,
    ['업무대장 — 내 기록', `${today} 내보냄 · 메모 ${memos.length}건 (보관 메모 제외)`]
  )
  L.ws.eachRow((row, n) => {
    if (n <= L.head) return
    for (const c of [5, 6, 7, 12]) {
      row.getCell(c).numFmt = DATE_FMT
      row.getCell(c).alignment = center
    }
    row.getCell(9).numFmt = '#,##0'
    row.getCell(1).alignment = center
    row.getCell(10).alignment = center
    const s = row.getCell(4)
    s.font = { bold: true, color: { argb: ST_COLOR[s.value] || 'FF6B7280' } }
    s.alignment = center
    if (s.value === '완료') row.getCell(3).font = { color: { argb: 'FF6B7280' } }
  })
  const r0 = L.head + 1
  const r1 = L.head + Math.max(memos.length, 1)
  L.ws.addRow([])
  const total = L.ws.addRow(['', '', '합계', '', '', '', '', '', { formula: `SUM(I${r0}:I${r1})` }])
  total.font = { bold: true }
  total.getCell(9).numFmt = '#,##0'

  // ② 진행 기록
  const hist = []
  memos.forEach((m, i) =>
    (m.history || []).forEach((h) =>
      hist.push([i + 1, areaName(m), m.title || '(제목 없음)', day(h.date), h.text || '', h.done ? '✓' : '', day(h.doneAt)])
    )
  )
  const H = sheet(
    '진행 기록',
    [['메모 번호', 9], ['분야', 11], ['메모 제목', 32], ['날짜', 10], ['내용', 40], ['체크', 6], ['체크한 날', 10]],
    hist
  )
  H.ws.eachRow((row, n) => {
    if (n <= H.head) return
    for (const c of [1, 4, 6, 7]) row.getCell(c).alignment = center
    row.getCell(4).numFmt = DATE_FMT
    row.getCell(7).numFmt = DATE_FMT
  })

  // ③ 분야별 요약 — 업무대장을 세는 수식이라 대장을 고치면 따라 바뀐다
  const R = (c) => `업무대장!$${c}$${r0}:$${c}$${r1}`
  const summary = AREA_NAMES.map((a) => [
    a,
    { formula: `COUNTIF(${R('B')},"${a}")` },
    { formula: `COUNTIFS(${R('B')},"${a}",${R('D')},"완료")` },
    { formula: `COUNTIFS(${R('B')},"${a}",${R('D')},"진행중")` },
    { formula: `COUNTIFS(${R('B')},"${a}",${R('D')},"할일")` },
    { formula: `SUMIF(${R('B')},"${a}",${R('I')})` },
  ])
  const S = sheet('분야별 요약', [['분야', 11], ['전체', 8], ['완료', 8], ['진행중', 8], ['할일', 8], ['금액 합계', 14]], summary)
  S.ws.eachRow((row, n) => {
    if (n <= S.head) return
    row.getCell(6).numFmt = '#,##0'
    for (let c = 2; c <= 5; c++) row.getCell(c).alignment = { horizontal: 'center' }
  })

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `내기록-업무대장-${today}.xlsx`
  // 화면에 잠깐 붙였다 뗀다 — 붙이지 않으면 브라우저에 따라 파일 이름이 안 붙는다
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  return memos.length
}
