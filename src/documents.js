// Parse in an isolated, time-limited worker. No files are written or URLs fetched.
import { parentPort, workerData } from 'node:worker_threads'
import { unzipSync } from 'fflate'
import { SaxesParser } from 'saxes'

const decoder = new TextDecoder('utf-8', { fatal: true })
const { bytes, kind } = workerData
let output = ''
function add(s) {
  output += s
  if (output.length > 256000) throw Error('too large')
}
async function pdf() {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: bytes, useSystemFonts: false, disableFontFace: true, verbosity: 0 })
  try {
    const doc = await task.promise
    if (doc.numPages > 300) throw Error('page limit')
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      for (const item of content.items) if ('str' in item) add(item.str + (item.hasEOL ? '\n' : ' '))
      add('\n')
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
}
function parse(bytes, handlers) {
  const parser = new SaxesParser({ xmlns: true })
  parser.on('doctype', () => {
    throw Error('DTD not accepted')
  })
  for (const [event, handler] of Object.entries(handlers)) parser.on(event, handler)
  parser.write(decoder.decode(bytes)).close()
}
function office() {
  const re = {
    docx: /^word\/document\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
    xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
  }[kind]
  let size = 0
  const parts = unzipSync(bytes, {
    filter: (f) => {
      if (!re.test(f.name)) return false
      size += f.originalSize
      if (size > 16 * 1024 * 1024) throw Error('archive too large')
      return true
    },
  })
  const strings = []
  if (parts['xl/sharedStrings.xml']) {
    let value = '',
      collect = false
    parse(parts['xl/sharedStrings.xml'], {
      opentag: ({ local }) => {
        if (local === 't') collect = true
      },
      text: (t) => {
        if (collect) value += t
      },
      closetag: ({ local }) => {
        if (local === 't') collect = false
        if (local === 'si') {
          strings.push(value)
          value = ''
        }
      },
    })
    delete parts['xl/sharedStrings.xml']
  }
  for (const name of Object.keys(parts).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    let collect = false,
      shared = false,
      value = ''
    parse(parts[name], {
      opentag: (node) => {
        if (node.local === 'c') {
          shared = node.attributes.t?.value === 's'
          const cell = node.attributes.r?.value
          if (cell) add(cell + '=')
        }
        if (node.local === 't' || node.local === 'v') collect = true
        if (node.local === 'tab') add('\t')
        if (node.local === 'br') add('\n')
      },
      text: (t) => {
        if (collect) value += t
      },
      closetag: ({ local }) => {
        if (local === 't' || local === 'v') {
          add(shared ? (strings[Number(value)] ?? '') : value)
          collect = false
          value = ''
        }
        if (local === 'c') {
          add('\t')
          shared = false
        }
        if (local === 'p' || local === 'row') add('\n')
      },
    })
    add('\n')
  }
}
try {
  if (kind === 'pdf') await pdf()
  else office()
  parentPort.postMessage(output.trim())
} catch {
  parentPort.postMessage('')
}
