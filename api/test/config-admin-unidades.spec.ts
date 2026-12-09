import { montarTela, OpcoesTela, Tela } from './omni-falso';

// Unidades (filiais) na tela de admin: um CNPJ e uma chave por filial, com os atendentes (e, opcional, as filas) da Kentro.

const config = { api_url: 'https://api.teste', chave_admin: 'ksa_1' };
const loja = { status: 200, body: { id: 'l1', nome: 'Rede X', status: 'ativa', plano: 'gratis', papel: 'admin' } };
const CAMPOS = [{ chave: 'url_api', rotulo: 'Endereço da API', tipo: 'url', obrigatorio: true }];
const CAMPOS_UNIDADE = [
  { chave: 'cnpj', rotulo: 'CNPJ da filial', tipo: 'texto', obrigatorio: true },
  { chave: 'api_key', rotulo: 'Chave de integração da filial', tipo: 'segredo', obrigatorio: true },
  { chave: 'retirada_cidade', rotulo: 'Retirada: cidade', tipo: 'texto', obrigatorio: false },
];
const conectores = {
  status: 200,
  body: [
    { id: 'falso', nome: 'Falso', capacidades: { buscaTextual: true }, camposDeCredencial: [{ chave: 'token', rotulo: 'Token', tipo: 'segredo', obrigatorio: true }] },
    {
      id: 'automatiza-api',
      nome: 'ERP Automatiza (API)',
      capacidades: { buscaTextual: true, categorias: true, estoque: true, criarPedido: true },
      camposDeCredencial: CAMPOS,
      camposDeUnidade: CAMPOS_UNIDADE,
      sincronizacao: { minutos: 60 },
      atualizacao: { minutos: 5 },
    },
  ],
};
const integracao = { status: 200, body: { plataforma: 'automatiza-api', status: 'ok', ultimoTesteEm: null, ultimoErro: null, credenciais: { url_api: 'https://erp.teste' } } };
const semIntegracao = { status: 404, body: { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'x' } } };
const centro = {
  id: '11111111-1111-4111-8111-111111111111',
  nome: 'Filial Centro',
  atendentes: [21],
  filas: [3],
  padrao: true,
  status: 'ok',
  ultimoTesteEm: null,
  ultimoErro: null,
  credenciais: { cnpj: '11222333000181', api_key: '••••' },
};
const nova = { ...centro, id: '22222222-2222-4222-8222-222222222222', nome: 'Filial Bairro', atendentes: [22], filas: [], padrao: false, status: 'pendente', credenciais: { cnpj: '11444777000161', api_key: '••••' } };
const sincronizado = { status: 200, body: { sincronizadoEm: new Date().toISOString(), total: 812, categorias: 12, sincronizando: false, ultimoErro: null, ultimoErroEm: null } };
const USUARIOS = [
  { id: 22, name: 'Bruno' },
  { id: 21, name: 'Ana' },
];
const FILAS = [
  { id: 3, name: 'Centro' },
  { id: 4, name: 'Bairro' },
];

function tela(respostas: OpcoesTela['respostas'], extra: Partial<OpcoesTela> = {}) {
  return montarTela('admin/config.html', {
    config,
    filas: FILAS,
    usuarios: USUARIOS,
    respostas: {
      'GET /v1/loja': loja,
      'GET /v1/conectores': conectores,
      'GET /v1/loja/integracao': integracao,
      'GET /v1/loja/catalogo-sincronizado': sincronizado,
      'GET /v1/loja/unidades': { status: 200, body: [centro] },
      ...respostas,
    },
    ...extra,
  });
}

const chamadasDe = (t: Tela, metodo: string, caminho: string) => t.chamadas.filter((c) => c.method === metodo && new URL(c.url).pathname === caminho);

describe('aba Integração: unidades (filiais)', () => {
  let t: Tela;
  afterEach(() => t?.fechar());

  it('lista as filiais com CNPJ, atendentes, filas, situação e o catálogo de cada uma', async () => {
    t = await tela({});
    await t.esperar(20);
    expect(t.visivel('bloco-unidades')).toBe(true);
    expect(t.visivel('unidades-aviso')).toBe(false);
    const item = t.document.querySelector(`[data-unidade="${centro.id}"]`)!;
    expect(item.querySelector('strong')!.textContent).toBe('Filial Centro (padrão)');
    expect(item.textContent).toContain('CNPJ 11.222.333/0001-81 · Atendentes: Ana · Filas: Centro · Conectada');
    expect(item.textContent).toMatch(/Catálogo: 812 produtos · 12 categorias · sincronizado hoje às \d\d:\d\d/);
    const consultas = chamadasDe(t, 'GET', '/v1/loja/catalogo-sincronizado').map((c) => new URL(c.url).searchParams.get('unidade'));
    expect(consultas).toContain(centro.id);
    expect(t.texto('banco-ajuda')).toContain('Com filiais, cada uma tem a sua cópia');
  });

  it('integração ainda não salva: pede para salvar antes de cadastrar filiais', async () => {
    t = await tela({ 'GET /v1/loja/integracao': semIntegracao });
    await t.esperar(10);
    const select = t.document.getElementById('plataforma') as HTMLSelectElement;
    select.value = 'automatiza-api';
    select.dispatchEvent(new t.document.defaultView!.Event('change', { bubbles: true }));
    expect(t.visivel('bloco-unidades')).toBe(true);
    expect(t.texto('unidades-aviso')).toBe('Salve a integração para cadastrar as filiais.');
    expect((t.document.getElementById('btn-nova-unidade') as HTMLButtonElement).disabled).toBe(true);
    expect(chamadasDe(t, 'GET', '/v1/loja/unidades')).toHaveLength(0);
  });

  it('cadastra uma filial: grava, testa a conexão e lê os produtos só dela', async () => {
    t = await tela({
      'POST /v1/loja/unidades': { status: 201, body: nova },
      [`POST /v1/loja/unidades/${nova.id}/testar`]: { status: 200, body: { ok: true, nomeLoja: 'FARMACIA BAIRRO' } },
      'POST /v1/loja/catalogo-sincronizado/sincronizar': sincronizado,
    });
    await t.esperar(20);
    await t.clicar('btn-nova-unidade');
    await t.esperar(5);
    expect(t.visivel('form-unidade')).toBe(true);
    expect([...t.document.querySelectorAll('#campos-unidade input')].map((i) => i.id)).toEqual(['un-campo-cnpj', 'un-campo-api_key', 'un-campo-retirada_cidade']);
    expect((t.document.getElementById('un-campo-api_key') as HTMLInputElement).type).toBe('password');
    // Atendentes em ordem alfabética; a Ana já é da filial Centro: aparece travada, com o nome dela.
    const atendentes = [...t.document.querySelectorAll('#un-atendentes input')] as HTMLInputElement[];
    expect(atendentes.map((c) => [c.getAttribute('data-atendente'), c.disabled])).toEqual([
      ['21', true],
      ['22', false],
    ]);
    expect(t.document.getElementById('un-atendentes')!.textContent).toContain('Ana (filial Filial Centro)');
    // As filas ficam recolhidas, como opção para os links da IA e da URA.
    expect((t.document.getElementById('un-bloco-filas') as HTMLDetailsElement).open).toBe(false);
    const caixas = [...t.document.querySelectorAll('#un-filas input')] as HTMLInputElement[];
    expect(caixas.map((c) => [c.getAttribute('data-fila'), c.disabled])).toEqual([
      ['3', true],
      ['4', false],
    ]);

    await t.clicar('btn-salvar-unidade');
    expect(t.texto('resultado-unidades')).toBe('Dê um nome à filial (ex.: Filial Centro).');
    t.preencher('un-nome', ' Filial  Bairro ');
    await t.clicar('btn-salvar-unidade');
    expect(t.texto('resultado-unidades')).toBe('Preencha o campo CNPJ da filial.');
    t.preencher('un-campo-cnpj', '11.444.777/0001-61');
    t.preencher('un-campo-api_key', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d');
    atendentes[1].checked = true;
    await t.clicar('btn-salvar-unidade');
    await t.esperar(30);

    expect(chamadasDe(t, 'POST', '/v1/loja/unidades').map((c) => JSON.parse(c.body!))).toEqual([
      { nome: 'Filial Bairro', atendentes: [22], filas: [], padrao: false, credenciais: { cnpj: '11.444.777/0001-61', api_key: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', retirada_cidade: '' } },
    ]);
    expect(chamadasDe(t, 'POST', `/v1/loja/unidades/${nova.id}/testar`)).toHaveLength(1);
    const sincronizacoes = chamadasDe(t, 'POST', '/v1/loja/catalogo-sincronizado/sincronizar');
    expect(sincronizacoes.map((c) => new URL(c.url).searchParams.get('unidade'))).toEqual([nova.id]);
    expect(t.texto('resultado-unidades')).toMatch(/^Filial Filial Bairro salva e conectada\. Catálogo: 812 produtos/);
    expect(t.visivel('form-unidade')).toBe(false);
  });

  it('teste que falha mostra o motivo; remover pede confirmação', async () => {
    t = await tela({
      [`POST /v1/loja/unidades/${centro.id}/testar`]: { status: 200, body: { ok: false, mensagem: 'A chave não vale para este CNPJ.' } },
      [`DELETE /v1/loja/unidades/${centro.id}`]: { status: 200, body: { ok: true } },
    });
    await t.esperar(20);
    const botoes = () => [...t.document.querySelectorAll(`[data-unidade="${centro.id}"] button`)] as HTMLButtonElement[];
    botoes().find((b) => b.textContent === 'Testar')!.click();
    await t.esperar(10);
    expect(t.texto('resultado-unidades')).toBe('A filial Filial Centro não conectou: A chave não vale para este CNPJ.');
    botoes().find((b) => b.textContent === 'Remover')!.click();
    await t.esperar(10);
    expect(chamadasDe(t, 'DELETE', `/v1/loja/unidades/${centro.id}`)).toHaveLength(1);
    expect(t.texto('resultado-unidades')).toBe('Filial Filial Centro removida.');
  });

  it('editar mantém a chave mascarada e a filial padrão não pode deixar de ser padrão por aqui', async () => {
    t = await tela({ [`PUT /v1/loja/unidades/${centro.id}`]: { status: 200, body: centro } });
    await t.esperar(20);
    ([...t.document.querySelectorAll(`[data-unidade="${centro.id}"] button`)] as HTMLButtonElement[]).find((b) => b.textContent === 'Editar')!.click();
    await t.esperar(5);
    expect(t.valor('un-nome')).toBe('Filial Centro');
    expect(t.valor('un-campo-api_key')).toBe('••••');
    const padrao = t.document.getElementById('un-padrao') as HTMLInputElement;
    expect(padrao.checked).toBe(true);
    expect(padrao.disabled).toBe(true);
    await t.clicar('btn-salvar-unidade');
    await t.esperar(10);
    expect(JSON.parse(chamadasDe(t, 'PUT', `/v1/loja/unidades/${centro.id}`)[0].body!)).toEqual({
      nome: 'Filial Centro',
      atendentes: [21],
      filas: [3],
      padrao: true,
      credenciais: { cnpj: '11222333000181', api_key: '••••', retirada_cidade: '' },
    });
  });

  it('cada totem escolhe a filial do estoque', async () => {
    const configuracoes = {
      status: 200,
      body: {
        tema: { nome: 'Rede X', corPrimaria: '#7C3AED', layout: 'grade', destaque: true },
        entrega: { habilitada: true },
        retirada: { habilitada: true },
        lojasRetirada: [{ id: 'centro', nome: 'Loja Centro', endereco: 'Rua B, 2', horario: '', orientacoes: '' }],
        frete: { regra: 'a_combinar' },
        expiracaoLinkDias: 7,
        modoPedido: 'criar_pedido',
        categoriasOcultas: [],
        urlCapturaKentro: null,
        mostrarPrecos: true,
      },
    };
    const totem = { id: 't1', nome: 'Entrada', url: 'https://api.teste/totem/abc', lojaRetiradaId: 'centro', unidadeId: null, loja: { id: 'centro', nome: 'Loja Centro' }, ativo: true, criadoEm: '2026-12-09T12:00:00.000Z' };
    t = await tela({
      'GET /v1/loja/configuracoes': configuracoes,
      'GET /v1/loja/unidades': { status: 200, body: [centro, nova] },
      'GET /v1/loja/totens': { status: 200, body: { pendencias: [], totens: [totem] } },
      'PATCH /v1/loja/totens/t1': { status: 200, body: { ...totem, unidadeId: nova.id } },
    });
    await t.esperar(20);
    await t.clicar('botao-aba-totens');
    await t.esperar(10);
    const filial = t.document.querySelector('[data-totem="t1"] select[aria-label^="Filial"]') as HTMLSelectElement;
    expect([...filial.options].map((o) => o.textContent)).toEqual(['Estoque da filial padrão', 'Estoque da filial Filial Centro', 'Estoque da filial Filial Bairro']);
    expect(filial.value).toBe('');
    filial.value = nova.id;
    filial.dispatchEvent(new t.document.defaultView!.Event('change', { bubbles: true }));
    await t.esperar(10);
    expect(chamadasDe(t, 'PATCH', '/v1/loja/totens/t1').map((c) => JSON.parse(c.body!))).toEqual([{ unidadeId: nova.id }]);
    expect(t.texto('resultado-totens')).toMatch(/^O totem passa a vender o catálogo e o estoque da filial escolhida\./);
  });
});
