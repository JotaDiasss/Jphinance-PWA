# Banco compartilhado do Jphinance

O Mac e o PWA usam o mesmo projeto Supabase. Esta pasta é a fonte das migrações do PostgreSQL. A conta vem do Supabase Auth, e as funções SQL usam a identidade autenticada da requisição. A Data API expõe apenas as funções públicas do Jphinance. As tabelas têm RLS ativa e ficam no schema privado `jphinance_private`.

## Contrato da API

As funções recebem o token da sessão do próprio usuário. As operações de sincronização exigem uma sessão com autenticação multifator (AAL2).

| Função | Entrada e resultado |
| --- | --- |
| `jphinance_account_key` | Recebe `p_master`, uma chave proposta de 32 bytes em Base64. Retorna `key` com a chave mestre de 32 bytes da conta, criando-a na primeira solicitação. Contas com histórico cifrado legado precisam de migração com a chave original antes de habilitar a nova chave. Esta função é acessada diretamente pelo cliente no Supabase. |
| `jphinance_vault` | Contrato legado. Sem argumentos, consulta o cofre. Retorna `setup_required` ou `ready` e o envelope da chave anterior quando disponível. Com `p_salt`, `p_nonce` e `p_wrapped_key`, inicializa o envelope uma única vez. O cliente que recebe `created: false` usa o envelope retornado. |
| `jphinance_push` | Recebe `p_operation_id`, `p_record_id`, `p_base_version`, `p_deleted` e, para dados ativos, `p_nonce` e `p_ciphertext`. Retorna `applied` com a versão, `conflict` com a versão atual do registro, `refresh_required` para uma operação protegida por cursor ou `setup_required` se faltar configurar o cofre. |
| `jphinance_pull` | Recebe `p_after_cursor` e `p_limit` (1 a 100, padrão 50). Retorna `changes`, `next_cursor` e `has_more`. Aplique cada página localmente junto com seu cursor antes de buscar a próxima. Comece em zero em um aparelho novo. |

Uma alteração aplicada recebe um número crescente na conta. Para cada registro, o número da última alteração é sua versão. Envie `p_base_version = 0` para um registro novo. Uma exclusão é uma nova versão com `p_deleted = true` e sem nonce ou ciphertext. Uma cópia antiga do registro encontra essa versão de exclusão. Uma restauração intencional usa a versão da exclusão como base.

Repita uma operação com o mesmo UUID e os mesmos argumentos se perder a resposta. Se o servidor já a gravou, ele devolve a versão original. Em caso de conflito, os clientes devem guardar a alteração pendente e a versão recebida. Envie a resolução como uma nova operação com a versão atual como base. Use UUIDs distintos para aportes e outras movimentações independentes.

Para uma retirada, o cliente baixa as alterações, calcula o saldo localmente e envia o cursor observado em `p_expected_cursor`. O PostgreSQL só aplica a operação se esse cursor continuar atual. Ao receber `refresh_required`, o cliente baixa novamente e revalida o saldo. Se duas retiradas juntas ultrapassarem o saldo, a segunda fica pendente para revisão no app. O banco só consegue comparar versões e cursores porque o saldo está cifrado.

## Criptografia

As operações de sincronização recebem identificadores opacos, revisões, nonces e ciphertext. A migração de 1 de dezembro de 2026 introduziu `jphinance_account_key`, que guarda a chave mestre no schema privado do banco e a entrega somente ao titular de uma sessão AAL2. O cliente deriva as chaves dos registros e cifra os dados antes da sincronização. A API Fastify intermedeia somente as operações de sincronização. A chave mestre é obtida diretamente do Supabase, sem passar pelo Fastify.

O envelope de recuperação legado v1 aceita salt de 16 bytes, nonce de 12 bytes e chave AES de 32 bytes envelopada em AES-GCM com tag de 16 bytes. As mudanças aceitam nonce de 12 bytes e ciphertext seguido da tag, até 64 KiB por registro. Envie os bytes em Base64 padrão, sem quebras de linha. Cada atualização cifrada usa um nonce novo no mesmo cofre.

Os clientes compartilham a derivação das chaves, os dados autenticados pelo AES-GCM e a conversão do livro anterior em IDs opacos. O código de recuperação legado permanece no cliente. As operações aplicadas formam um histórico para permitir retomada offline. O histórico ocupa espaço no projeto à medida que a sincronização é usada.

## Validação local e implantação

Use `supabase start` em uma instância local nova para aplicar as migrações e depois execute `psql -X "$JPHINANCE_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/sync.sql` com a URL local. O teste cria duas contas fictícias e reverte tudo ao terminar. Use um banco de teste, pois a verificação de exclusão supõe um banco vazio.

Para o piloto, use um projeto Supabase na região São Paulo e aplique a migração com `supabase link --project-ref <referência-do-projeto>` e `supabase db push`. O Mac e o PWA usarão a mesma URL de API e chave publicável. O código do cliente só precisa dessa chave publicável e da sessão da conta. A pasta do banco fica fora do catálogo de arquivos levado ao GitHub Pages.

## Configuração do piloto

Em Authentication, habilite a confirmação de e-mail. Os dois apps aceitam o link dos modelos padrão do Supabase e o código dos modelos em `templates/`. Para usar o link dentro do app, copie o endereço do botão do e-mail antes de abri-lo. O serviço de e-mail padrão atende aos membros da organização do projeto. Para cadastrar outros endereços, configure um provedor em Authentication → SMTP Settings e valide cadastro e recuperação com uma conta de teste.

Para gerar a pasta estática do piloto, siga a configuração e os comandos de build no [README do repositório](../../README.md). A API Fastify pode ser ativada com `JPHINANCE_API_URL` no build do frontend, mantendo as mesmas contas e o mesmo banco de dados. Publique a pasta construída no Cloudflare Pages. A versão no endereço antigo do GitHub Pages serve para acesso aos dados locais e exportação do backup. No domínio novo, entre e importe o backup na conta. No Mac, a opção **Copiar dados locais** também importa os registros que ainda faltam na conta.

A derivação v1 usa HKDF-SHA256 com salt do envelope e informação UTF-8 `jphinance:vault-wrap:v1` para envelopar a chave mestre. O código de recuperação começa com `JP1-`, seguido de 32 bytes em Base64 URL sem preenchimento. A chave mestre deriva as chaves dos registros e dos identificadores com salt UTF-8 `jphinance.keys.v1` e informações `record-encryption` e `record-id`. O identificador de registro é formado pelos primeiros 16 bytes do HMAC-SHA256 sobre a chave local UTF-8, com os bits de versão e variante de UUID v4. Os dados autenticados em AES-GCM são, respectivamente, `jphinance.vault.v1|usuário` e `jphinance.change.v1|usuário|registro|operação`. Os UUIDs desses campos usam letras minúsculas. O registro cifrado contém a chave local e o valor compatível com o livro dos dois apps.
