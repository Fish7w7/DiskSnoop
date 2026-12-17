# Relatório consolidado: 1.14.1 × 1.15.0 (Foundation Update)

> Fechamento da F9, em 17/12/2026. Compara a versão publicada **1.14.1** (tag `v1.14.1`, `2264b1f`) com a candidata **1.15.0** (branch `release/1.15.0`). O detalhe de cada fase está no [ROADMAP](ROADMAP.md), as medições estão em [`benchmarks/2026-12-17-f9.md`](benchmarks/2026-12-17-f9.md) e a arquitetura em [`ARQUITETURA.md`](ARQUITETURA.md).
> **Finalização (17/12/2026):** a versão oficial passou a 1.15.0 e os builds oficiais estão em `release/`, com os artefatos da 1.14.1 arquivados em `release/archive-v1.14.1/`. Os resultados das verificações sobre os executáveis oficiais estão na seção da F9 do [ROADMAP](ROADMAP.md), e os hashes nas [notas da versão](release-notes/GitHub-Release-v1.15.0.md).
> Escopo da 1.15: tornar dados e código evolutivos, sem recursos novos de limpeza, sem redesign e sem motor nativo.

## 1. Resumo

| Área | 1.14.1 | 1.15.0 |
|---|---|---|
| Gravação dos dados | `writeFile` direto | Temporário exclusivo, `fsync`, `.bak`, `rename` com novas tentativas; recuperação na abertura (F3) |
| Relatórios de scan | Todos num `scan-snapshots.json` (até 20, reescrito inteiro a cada scan) | Um `scans/<id>.json.gz` por relatório, mais `scans/index.json` com SHA-256; o arquivo antigo é preservado (F5) |
| Estado da quarentena | `status` em português | `state` canônico, `statusAtWrite` e reconciliação com o disco; o `status` legado continua sendo gravado (F4) |
| Erros IPC | Texto em português | `{ code, params }`, traduzidos na interface (F4) |
| Hard links | Contados uma vez por caminho | Bytes lógicos e bytes únicos; `measurementVersion: 2` (F6) |
| Tradução | Percorria todo o texto da tela, inclusive nomes e caminhos | Só os textos da interface; dados marcados com `translate="no"` (F7) |
| Renderer | 13 scripts, `innerHTML` da tela inteira a cada render | Bundle esbuild; shell persistente; Configurações, Histórico e Atualização em lit-html (F2, F8) |
| Log de auditoria | Sem limite | 5 × 5 MB com rotação segura (F3) |
| Abertura | Espera mínima de 420 a 900 ms | Sem espera artificial (F3) |
| Qualidade | Testes por regex e em VM; sem lint | `node --test` (309 testes), ESLint, knip, Playwright, mutações, benchmarks e fixtures 1.10 a 1.14.1 (F1, F2) |

## 2. Segurança

As proteções da 1.14.1 continuam ativas e foram conferidas no executável real da 1.15.0 e nos testes:
- **Janela:** CSP sem `unsafe-eval` e sem script inline, conferida no executável. Sandbox, `contextIsolation`, sem `require` ou `process` no renderer, navegação e novas janelas bloqueadas, permissões negadas.
- **IPC:** validação do remetente, por `ipc-guard`, e dos argumentos.
- **Caminhos:** pastas sincronizadas com a nuvem, caminhos sensíveis do Windows e itens com hard links (`linkedContent`) continuam bloqueados. No ciclo real, mover um caminho protegido foi recusado.
- **Atualizações:** só HTTPS em endereços do GitHub; tamanho e SHA-256 conferidos pelo `SHA256SUMS.txt` antes de salvar e de novo antes de abrir; release adulterada recusada.
- **Instância única:** a segunda abertura sai e a janela existente vem para a frente, no Portable real.
- **Novo na 1.15:**
  - os erros carregam um código, e não um texto livre que o renderer precise interpretar;
  - um registro da quarentena em estado contraditório fica bloqueado (`conflict`) em vez de ser alterado;
  - os relatórios são conferidos pelo SHA-256 ao abrir, e um arquivo compactado inflado é recusado sem ser carregado inteiro.

A cobertura das proteções é conferida por mutação: cada proteção é removida numa cópia do código, e os testes têm de falhar. Resultado da F9 na [seção 8](#8-testes-automatizados).

## 3. Desempenho

Medições novas da F9, com a mesma metodologia da F1. Valores entre ±5%, e os de uma única execução, não são declarados como ganho.

| Medida | 1.14.1 | 1.15.0 | Leitura |
|---|---:|---:|---|
| Boot na tela inicial (mediana) | 3.395 ms | 3.027 ms | −0,37 s, vindo da espera mínima removida (F3) |
| Boot com relatório (mediana) | 3.370 ms | 3.107 ms | −0,26 s, idem |
| Memória ociosa, todos os processos | 340,8 MB | 345,5 MB | +1,4%, dentro da variação |
| Memória depois do scan | 387,7 MB | 379,4 MB | −2,1%, dentro da variação |
| Scanner isolado (corpus, mediana de 5) | 3.557 ms | 3.424 ms | igual (variação) |
| Gravar relatório: 10.000 candidatos, 20 guardados (F5) | 5.334 ms / 1,6 GB | 259 ms / 111 MB | o custo deixa de crescer com o histórico |
| Abrir o histórico, mesmo cenário (F5) | 1.343 ms / 852 MB | 6,4 ms / 46 MB | lê só o índice |
| Render sem mudança no Histórico | 53,8 ms, 1.345 elementos recriados | 9,3 ms, 0 | lit-html (F8) |
| Download de atualização (49 estados) | 12.046 elementos criados | 25 | lit-html (F8) |
| Gravar `settings.json` em HD (F3) | 1,5 ms | 41,9 ms | custo do `fsync`; só por ação do usuário |
| Pico de memória do scan em `C:\Windows` (F6) | — | +30 MB (+28 a 32%) | **meta de 5% não atingida**; decisão aprovada: manter a precisão |
| Setup x64 | 92,07 MB | 92,11 MB | +40 KB |

O scan no app (do clique ao relatório) caiu de 14,5 s para 6,9 s nesta sessão, mas é uma execução única, e a diferença vem do cache do disco: o scanner isolado mostra o mesmo desempenho nas duas versões. **Não é um ganho da 1.15.**

## 4. Arquitetura

- **Processo principal:** `durable-store.js` (F3), `audit-log.js` (F3), `scan-store.js` (F5), `app-error.js` com os códigos de erro (F4), `quarantine-records.js` e `quarantine-recovery.js` com estados, reconciliação e recuperação (F4).
- **Scanner:** contabiliza hard links por `dev` + `ino`. Os bytes ficam com o menor caminho normalizado, e o `lstat` com BigInt só é usado acima de 2^53 (F6).
- **Renderer:**
  - bundle esbuild com o mesmo `index.html`, validado pelo `ipc-guard` (F2);
  - `i18n.js` com regiões protegidas (F7);
  - shell persistente com slots e as abas lit-html em `src/renderer/tabs/` (F8).
- **Dependências novas:** `lit-html`, empacotada no bundle, e, só para desenvolvimento, `esbuild`, `eslint`, `@eslint/js`, `@playwright/test`, `@electron/asar` e `knip`. Todas aprovadas (A5).
- **Sete abas continuam no renderer legado:** Visão geral, Pastas, Arquivos, Candidatos, Duplicados, Sobras e Quarentena. A migração não faz parte da 1.15.

## 5. Precisão

- **Corpus:** a contagem é exata contra uma recontagem independente. São 27.767 arquivos, 2.039.431.719 bytes lógicos e 1.867.502.209 bytes únicos; os 171.929.510 bytes restantes são de hard links, em 913 caminhos e 300 identidades.
- **`C:\Windows`:** 9,79 GB (27,8% do total lógico) eram contados mais de uma vez pela 1.14.1.
- **Relatórios antigos** mantêm os números que tinham (`measurementVersion` 1), e a comparação entre relatórios de métodos diferentes avisa sobre isso. Os relatórios das versões 1.10.0 a 1.14.1 carregam com totais idênticos aos que a 1.14.1 lê.
- **Espaço alocado:** continua não medido (`allocatedBytes: null`). Fica para o motor nativo.

## 6. Compatibilidade

| Verificação | Como | Resultado |
|---|---|---|
| Dados das versões 1.10.0 a 1.14.1 (6 relatórios, 12 registros da quarentena em todos os formatos) | `bench/legacy-fixtures.js golden` com o app candidato, comparado à referência gravada pela 1.14.1 | Totais, candidatos e duplicados iguais nos 6 relatórios; histórico 6/6 com snapshot. Os 12 registros mantêm status, caminhos e tamanho. O registro com status editado à mão fica em `conflict`. `history.json` e `scan-snapshots.json` intactos |
| Ciclo 1.14.1 → 1.15 → 1.14.1 → 1.15 com os dois apps reais e o mesmo perfil | `bench/compat-cycle.js` (worktree da tag e candidata, interface e IPC reais) | **27/27**: veja a lista abaixo |
| Ciclo com o código real da tag nos testes | `quarantine-migration.test.js`, `scan-store.test.js` | Passam (inclui move e exclusão interrompidos na 1.14.1) |
| Atualização 1.14.1 → 1.15.0 | 1.14.1 em modo Portable, GitHub simulado servindo o Portable 1.15.0 de verdade (`bench/lib/fake-github.js`, sem rede) | Disponível → baixado → SHA-256 conferido → a 1.15.0 baixada abre com o mesmo perfil, histórico, snapshot e configurações |

O que o ciclo de compatibilidade (`compat-cycle.js`) confere:
- tema e idioma mantidos;
- o histórico da 1.14.1 abre na 1.15;
- os registros da 1.14.1 aparecem como em quarentena;
- `scan-snapshots.json` não recebe relatórios novos;
- a 1.14.1 vê os dois registros e restaura o item que a 1.15 pôs em quarentena;
- a 1.15 reconhece essa restauração, importa o scan feito na 1.14.1 e restaura o item que a 1.14.1 moveu;
- caminho protegido recusado;
- a aba Histórico em lit-html mostra os 3 relatórios.

**Mudanças de compatibilidade** (todas documentadas no README):
- `quarantine.json` passa a ter `v: 2`. Antes da primeira gravação, uma cópia do arquivo anterior é guardada.
- Os relatórios novos ficam em `scans/` e aparecem como **Snapshot ausente** na 1.14.1 (decisão A4), sem perda.
- O status "Excluído permanentemente" é gravado sem acento, como a 1.14.1 compara.

## 7. Limitações conhecidas

- Um **Limpar histórico** feito na 1.14.1 não alcança `scans/` (A4). Os relatórios continuam no disco até uma limpeza na 1.15.
- **Memória com muitos hard links:** cerca de 215 B por arquivo e pico de +30 MB em `C:\Windows` (meta de 5% não atingida, decisão aprovada).
- **Migração de um `scan-snapshots.json` muito grande** (265 MB no teste): usa até cerca de 850 MB uma vez e atrasa a aba Histórico até terminar.
- **Relatório danificado:** só é descoberto ao ser aberto.
- **Durabilidade:** o `fsync` reduz a janela de perda, mas não é garantia. A recuperação na abertura continua necessária.
- **Gravações duráveis em HD:** custam de 24 a 59 ms. Não foram medidas em SSD.
- **Traduções:**
  - textos fixos da interface ainda dependem do dicionário (511 frases e 111 padrões);
  - `aria-label` fixos e as palavras de confirmação (EXCLUIR, APAGAR) continuam em português.
- **Executáveis sem assinatura de código:** o processo está documentado em [`ASSINATURA-DIGITAL.md`](ASSINATURA-DIGITAL.md) (A1).
- **Benchmarks:** cache frio não medido (procedimento não validado).
- **Não executado de verdade nesta fase** (ver a [seção 9](#9-validações-que-dependem-do-mantenedor)): instalação do Setup e atualização pelo instalador.

**Regressões encontradas na F9:** nenhuma no app. Três correções foram feitas, todas em testes, ferramentas e conteúdo:
- `tests/safety-integration.test.js` usava `git ls-tree` com caminho relativo à pasta atual e falhava quando a verificação de mutações o rodava de uma cópia. Agora usa `--full-tree`. O problema existia desde a 1.14.1.
- O check de modo de `bench/portable-check.js` encontrava "Portable" nas notas da versão. Agora lê a linha **Modo do app**.
- Faltava a entrada da 1.15.0 em `local-changelog.js`. Sem ela, a aba Atualização ficaria sem novidades depois da troca de versão, e o teste que exige a entrada falharia. A entrada foi adicionada.

## 8. Testes automatizados

| Suíte | Resultado |
|---|---|
| `npm test` (`node --test`) | 308 testes: 307 passam, 1 pulado, 0 falhas. O pulado usa uma pasta real com diferenciação de maiúsculas, que exige elevação ou o recurso do WSL nesta máquina; o mesmo caso é coberto pelo teste do livro de contabilização e por mutação. |
| Mutações (`scripts/mutation-check.js`) | **78/78** pegas (A2 corrigida na F9: era uma mutação equivalente) |
| Playwright em desenvolvimento | 10/10 |
| Playwright no executável empacotado (`win-unpacked` com a versão oficial 1.14.1, `E2E_EXECUTABLE`) | 10/10 |
| `portable-check` no Portable 1.15.0 real | 16/16 (CSP, scanner, 3 abas lit-html sem mutação no render sem mudança, modo Portable, instância única, fechamento normal, persistência após reiniciar) |
| Ciclo de compatibilidade e atualização (`compat-cycle.js`) | 27/27 |
| Matriz 1.10.0 a 1.14.1 (`legacy-fixtures.js golden`) | Igual à referência da 1.14.1 |
| ESLint | 121 arquivos; 0 problemas novos (21 antigos na baseline) |
| knip | Sem problemas |
| `npm run check` | 75 arquivos OK |
| `verify-package` | OK nos dois builds |
| `release-checksums verify` (candidatos 1.15.0) | Setup, Portable, blockmap, `latest.yml` e `SHA256SUMS.txt` conferem |

**Instáveis:** nenhum teste falhou de forma intermitente nas rodadas finais. A corrida de 32 ms do Playwright, corrigida na F8, não voltou a aparecer.

## 9. Validações que dependem do mantenedor

Nenhuma destas foi marcada como feita:
- instalação do Setup 1.15.0 numa máquina limpa ou VM, incluindo o desinstalador;
- atualização real pelo instalador (Setup 1.14.1 → 1.15.0) depois da publicação;
- rechecagem elevada com o prompt do UAC;
- conferência visual manual (as capturas automáticas estão na seção 8 do relatório de benchmarks);
- execução do CI ampliado (`ci.yml` com lint, testes e Playwright) no GitHub, que ainda não rodou para a branch da 1.15.

## 10. Adiado para versões futuras

- **1.16.0:**
  - otimização da memória dos hard links;
  - tradutor de texto renderizado sem `new RegExp` por texto;
  - migração incremental de `scan-snapshots.json`;
  - `listDrives` no boot (cerca de 2,5 s);
  - cache frio;
  - decisão sobre o motor nativo.
- **Motor nativo (1.18):** espaço alocado, hard links por FileId e placeholders de nuvem.
- **2.0:** remoção do dicionário e do `status` legado da quarentena.
- **Migração das outras sete abas para lit-html:** sem versão definida.
