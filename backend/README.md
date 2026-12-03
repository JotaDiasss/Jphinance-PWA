# Backend do Jphinance

A API Fastify usa TypeScript e Node.js 22 ou superior. O Supabase continua responsável pela autenticação, PostgreSQL e persistência dos registros. A API recebe os dados de sincronização cifrados e repassa as três operações para as funções SQL já utilizadas pelo Mac. A sessão do próprio usuário é enviada ao Supabase, que valida sua assinatura, validade e as permissões. As funções SQL exigem a verificação multifator (AAL2) e limitam os dados à conta autenticada.

## Estrutura

- `src/app.ts` — inicialização do Fastify, CORS e tratamento de erros.
- `src/config.ts` — configuração de ambiente.
- `src/sync/` — contratos de API, validação, rotas e integração com o Supabase.
- `supabase/` — migrações, modelos de e-mail e testes de isolamento do banco de dados.
- `test/` — testes da API com o cliente Supabase simulado.

## Desenvolvimento

```sh
cd backend
npm ci
cp .env.example .env
# Preencha .env com a URL, a chave publicável e os endereços do frontend.
npm run dev
```

O servidor local padrão é `http://127.0.0.1:3000`. Para o frontend usar a API, configure `JPHINANCE_API_URL` junto à configuração do Supabase conforme o [README do repositório](../README.md). Sem esse endereço, o cliente continua usando diretamente o Supabase.

## Contrato HTTP

| Método e caminho | Corpo JSON | Resultado |
|---|---|---|
| GET /health | — | Estado da API. |
| POST /v1/vault | `{}` ou `p_salt`, `p_nonce`, `p_wrapped_key` | Estado ou envelope anterior do cofre. |
| POST /v1/push | `p_operation_id`, `p_record_id`, `p_base_version`, `p_deleted`, `p_nonce`, `p_ciphertext`, `p_expected_cursor` | Resultado da gravação ou conflito. |
| POST /v1/pull | `p_after_cursor`, `p_limit` | Registros cifrados paginados e próximo cursor. |

As rotas de sincronização recebem `Authorization: Bearer <access_token>` e `Content-Type: application/json`. Os corpos e resultados seguem o [contrato das funções do banco](supabase/README.md). As respostas de erro contêm um código; detalhes internos do banco e diagnósticos de rede permanecem fora das respostas e dos logs. A API não repete gravações automaticamente. O cliente mantém a fila offline e o UUID de cada operação para repetir quando necessário.

Cadastro, autenticação, recuperação de senha, MFA e a RPC `jphinance_account_key` continuam acessíveis diretamente pelo Supabase. A API Fastify não recebe a chave mestre que o cliente usa para abrir os registros.

## Implantação

Para um serviço Node.js, rode os seguintes comandos na pasta `backend`:

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run start
```

Em produção, configure `HOST=0.0.0.0` (conforme sua plataforma), `PORT`, a URL HTTPS do projeto Supabase, a chave publicável `sb_publishable_...` e `JPHINANCE_ALLOWED_ORIGINS` com os endereços HTTPS exatos dos frontends separados por vírgulas. A lista de CORS não aceita curingas. A plataforma de hospedagem deve oferecer HTTPS publicamente. O endereço `/health` pode ser usado como verificação de disponibilidade.

O GitHub Pages hospeda arquivos estáticos. O servidor Node precisa de hospedagem própria, como um serviço de contêiner ou plataforma Node. O banco Supabase permanece no projeto existente. Não é necessário migrar ou recriar as contas para ativar a API. Use somente a chave publicável no servidor.

Para os testes de SQL, execute os comandos documentados em [supabase/README.md](supabase/README.md) a partir de `backend/`, usando uma instância de teste.
