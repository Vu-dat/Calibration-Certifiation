'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const script = Buffer.from(`
$ErrorActionPreference = 'Stop'
$word = $null
$document = $null
$inputPath = $env:LABMASTER_WORD_INPUT
$confirmConversions = $false
$readOnly = $true
$doNotSave = 0
try {
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $document = $word.Documents.Open([ref]$inputPath, [ref]$confirmConversions, [ref]$readOnly)
    $document.ExportAsFixedFormat($env:LABMASTER_WORD_OUTPUT, 17)
} finally {
    try {
        if ($document) { $document.Close([ref]$doNotSave) }
    } finally {
        if ($word) { $word.Quit([ref]$doNotSave) }
    }
}
`, 'utf16le').toString('base64');

async function renderWordPreview(buffer) {
    if (process.platform !== 'win32') throw new Error('Máy chủ xem trước cần Microsoft Word trên Windows.');
    const folder = await mkdtemp(join(tmpdir(), 'labmaster-word-preview-'));
    const input = join(folder, 'certificate.docx');
    const output = join(folder, 'certificate.pdf');
    try {
        await writeFile(input, buffer);
        try {
            await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
                env: { ...process.env, LABMASTER_WORD_INPUT: input, LABMASTER_WORD_OUTPUT: output },
                windowsHide: true,
                timeout: 45000
            });
        } catch (error) {
            if (String(error.stderr).includes('80070520')) {
                throw new Error('Microsoft Word cần phiên đăng nhập Windows đang hoạt động để kết xuất bản xem trước.');
            }
            console.error('Microsoft Word preview failed:', error.stderr || error.code);
            throw new Error('Microsoft Word không kết xuất được bản xem trước trên máy chủ.');
        }
        return await readFile(output);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
}

module.exports = { renderWordPreview };
