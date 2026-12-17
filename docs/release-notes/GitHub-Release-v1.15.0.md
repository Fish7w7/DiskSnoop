## Português (Brasil)

A 1.15.0 (Foundation Update) reforça como o DiskSnoop guarda e mede os dados. Não traz recursos novos de limpeza nem muda o visual: a mudança está em dados mais seguros, medições mais exatas e uma base de código preparada para as próximas versões.

### Dados mais seguros

- Configurações, histórico, relatórios e registros da quarentena são gravados de forma atômica: arquivo temporário, `fsync` e troca. Uma queda de energia no meio de uma gravação deixa a versão anterior ou a nova, nunca um arquivo pela metade. Arquivos ilegíveis vão para `Recovery\` em vez de serem descartados.
- Cada relatório de scan fica num arquivo compactado próprio (`scans\<id>.json.gz`), com um índice. Abrir o histórico lê só o índice, e abrir um relatório lê só o arquivo dele. Com muitos relatórios grandes, o histórico abre em milissegundos e com muito menos memória do que antes. Um relatório danificado aparece como indisponível, sem afetar os outros.
- Os registros da quarentena guardam o estado num código que não depende do idioma. Antes da primeira gravação no novo formato, uma cópia do arquivo anterior é guardada. Um registro que não pode ser comprovado no disco aparece como **Requer revisão**, com restaurar e excluir bloqueados, em vez de ser alterado ou apagado.
- O log de auditoria passa a ter rotação: até 5 arquivos de 5 MB.

### Medições mais exatas

- Hard links (o mesmo arquivo em vários caminhos, comum em `C:\Windows\WinSxS`) deixam de inflar o total. O relatório mostra o tamanho lógico, como antes, e também os **bytes únicos** e os bytes contados mais de uma vez, que **não** são espaço liberável. Relatórios antigos continuam com os números que tinham, e a comparação avisa quando os métodos diferem.
- Com muitas pastas inacessíveis, o total continua exato e a lista mostra até 500 caminhos, com o aviso "Mostrando 500 de …".

### Interface

- Em inglês, nomes de arquivos, pastas e caminhos não são mais traduzidos por engano (por exemplo, uma pasta "Histórico" virava "History").
- Números e datas seguem o idioma escolhido.
- Configurações, Histórico e Atualização foram reescritas para atualizar só o que muda na tela: foco, cursor e rolagem são mantidos, e o progresso do download não redesenha a janela inteira.
- A abertura não espera mais um tempo mínimo artificial.

### Compatibilidade

- A 1.15.0 lê os dados das versões 1.10.0 a 1.14.1. Na primeira abertura, os relatórios de `scan-snapshots.json` são copiados para `scans\`; o arquivo antigo não é alterado.
- **Voltar para a 1.14.1 é seguro.** Configurações, histórico e quarentena continuam funcionando lá. Os relatórios criados pela 1.15.0 aparecem como "Snapshot ausente" na 1.14.1, mas não se perdem, e voltam a abrir quando você retornar para a 1.15.0. Os scans feitos na 1.14.1 nesse meio-tempo são importados uma vez.

### Limitações conhecidas

- Um **Limpar histórico** feito na 1.14.1 não alcança os relatórios guardados pela 1.15.0 em `scans\`. Eles deixam de aparecer no histórico, mas os arquivos continuam lá até uma limpeza feita na 1.15.0.
- Em pastas com muitos hard links, como `C:\Windows`, o scan usa cerca de 30 MB a mais de memória no pico.
- As gravações duráveis custam algumas dezenas de milissegundos a mais em HD, só quando o usuário age ou no fim do scan.

### Como atualizar

- **Setup:** use **Atualizações → Verificar agora** no aplicativo instalado, ou baixe o Setup x64.
- **Portable:** o download pelo aplicativo é conferido com o `SHA256SUMS.txt` da release antes de ser salvo e antes de ser aberto. Feche a versão antiga e abra o novo executável.
- Os executáveis continuam sem assinatura de código. Compare o SHA-256 com o `SHA256SUMS.txt` da release.

### Arquivos e SHA-256

| Arquivo | Bytes | SHA-256 |
|---|---:|---|
| `DiskSnoop-Portable-1.15.0-x64.exe` | 91.833.280 | `580fb56dfe356a74517d2f87b4508392bd27b36a147a41f9e45d2df60cf4fda1` |
| `DiskSnoop-Setup-1.15.0-x64.exe` | 92.114.721 | `5ce2ed8974796abf861aad2906fbc5a14b5346e4b8b18cd1318788900f4450f4` |

A lista completa, com o blockmap, está no `SHA256SUMS.txt` da release. No PowerShell: `Get-FileHash .\DiskSnoop-Setup-1.15.0-x64.exe -Algorithm SHA256`.

## English

1.15.0 (Foundation Update) strengthens how DiskSnoop stores and measures your data. It adds no new cleanup features and doesn't change the look. What changes is safer data, more accurate measurements, and a codebase ready for the next releases.

### Safer data

- Settings, history, scan reports, and quarantine records are written atomically: a temporary file, `fsync`, then a swap. A power loss during a write leaves either the previous version or the new one, never a half-written file. Unreadable files are moved to `Recovery\` instead of being discarded.
- Each scan report is stored in its own compressed file (`scans\<id>.json.gz`) with an index. Opening History reads only the index, and opening a report reads only its file. With many large reports, History opens in milliseconds and uses far less memory than before. A damaged report shows as unavailable without affecting the others.
- Quarantine records store their state as a language-independent code. Before the first write in the new format, a copy of the previous file is kept. A record that can't be confirmed on disk shows as **Needs review**, with restore and delete blocked, instead of being changed or removed.
- The audit log now rotates: up to 5 files of 5 MB each.

### More accurate measurements

- Hard links (the same file under several paths, common in `C:\Windows\WinSxS`) no longer inflate the total. The report shows the logical size, as before, plus **unique bytes** and the bytes counted more than once, which are **not** reclaimable space. Older reports keep their numbers, and comparisons warn when the methods differ.
- With many inaccessible folders, the total stays exact and the list shows up to 500 paths, with a "Showing 500 of …" note.

### Interface

- In English, file names, folder names, and paths are no longer translated by mistake (for example, a folder named "Histórico" used to show as "History").
- Numbers and dates follow the selected language.
- Settings, History, and Updates were rewritten to update only what changes on screen: focus, caret, and scroll position are kept, and download progress no longer redraws the whole window.
- Startup no longer waits for an artificial minimum time.

### Compatibility

- 1.15.0 reads data from versions 1.10.0 through 1.14.1. On first launch, reports in `scan-snapshots.json` are copied to `scans\`; the old file isn't changed.
- **Going back to 1.14.1 is safe.** Settings, history, and quarantine keep working there. Reports created by 1.15.0 show as "Snapshot missing" in 1.14.1, but they aren't lost, and they open again when you return to 1.15.0. Scans made in 1.14.1 in the meantime are imported once.

### Known limitations

- **Clear history** in 1.14.1 doesn't reach the reports 1.15.0 stored in `scans\`. They stop appearing in History, but the files stay until a clear done in 1.15.0.
- In folders with many hard links, such as `C:\Windows`, the scan uses about 30 MB more memory at peak.
- Durable writes cost a few tens of milliseconds more on hard drives, only when you act or at the end of a scan.

### How to update

- **Setup:** use **Updates → Check now** in the installed app, or download the x64 Setup.
- **Portable:** the in-app download is checked against the release's `SHA256SUMS.txt` before it's saved and again before it's opened. Close the old version and open the new executable.
- The executables are still not code-signed. Compare the SHA-256 with the release's `SHA256SUMS.txt`.

### Files and SHA-256

| File | Bytes | SHA-256 |
|---|---:|---|
| `DiskSnoop-Portable-1.15.0-x64.exe` | 91,833,280 | `580fb56dfe356a74517d2f87b4508392bd27b36a147a41f9e45d2df60cf4fda1` |
| `DiskSnoop-Setup-1.15.0-x64.exe` | 92,114,721 | `5ce2ed8974796abf861aad2906fbc5a14b5346e4b8b18cd1318788900f4450f4` |

The full list, including the blockmap, is in the release's `SHA256SUMS.txt`. In PowerShell: `Get-FileHash .\DiskSnoop-Setup-1.15.0-x64.exe -Algorithm SHA256`.
