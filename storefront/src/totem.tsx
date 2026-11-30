import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Api, ApiTotem } from './api';
import { ehErroDaApi } from './api';
import { App } from './app';
import type { EnderecoCep } from './cep';
import { iniciais } from './formato';
import { dataHora } from './impressao/comprovante';
import { ErroImpressora, impressoraDireta, NOMES_MODO, type ModoDireto } from './impressao/drivers';
import { comprovanteEscPos } from './impressao/escpos';
import type { ImpressaoTotem, TotemPublico } from './tipos';

// Totem de autoatendimento na loja física (/totem/:codigo). A tela inicial fica esperando o cliente; cada
// "começar" abre uma compra nova (sessão própria, carrinho vazio) e, no fim ou depois de um tempo parado, a tela
// volta ao início sozinha, sem deixar nada do cliente anterior.

export interface Esperas {
  /** Tempo sem toque até perguntar "ainda está aí?". */
  paradoMs: number;
  /** Segundos da pergunta até recomeçar. */
  avisoSegundos: number;
  /** Totem fora do ar: de quanto em quanto tempo tenta de novo. */
  tentarDeNovoMs: number;
}

export const ESPERAS_PADRAO: Esperas = { paradoMs: 90_000, avisoSegundos: 15, tentarDeNovoMs: 60_000 };

interface Props {
  apiTotem: ApiTotem;
  criarApiDaCompra: (token: string) => Api;
  buscarCep: (cep: string) => Promise<EnderecoCep | null>;
  esperas?: Esperas;
}

const COR_VALIDA = /^#[0-9a-f]{3,8}$/i;
const TOQUES = ['pointerdown', 'click', 'keydown', 'touchstart', 'wheel', 'input'] as const;

export function Totem({ apiTotem, criarApiDaCompra, buscarCep, esperas = ESPERAS_PADRAO }: Props) {
  const [info, setInfo] = useState<TotemPublico | null>(null);
  const [erro, setErro] = useState<{ titulo: string; mensagem: string } | null>(null);
  const [compra, setCompra] = useState<{ token: string; api: Api } | null>(null);
  const [iniciando, setIniciando] = useState(false);
  const [contagem, setContagem] = useState<number | null>(null);

  // Tela do totem: sem seleção de texto, sem zoom e sem "puxar para atualizar".
  useEffect(() => {
    document.documentElement.classList.add('totem');
    const viewport = document.querySelector('meta[name="viewport"]');
    viewport?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
  }, []);

  const ler = useCallback(async () => {
    try {
      const i = await apiTotem.ler();
      setInfo(i);
      setErro(null);
      if (COR_VALIDA.test(i.tema.corPrimaria)) document.documentElement.style.setProperty('--cor-primaria', i.tema.corPrimaria);
      if (i.tema.corTopo && COR_VALIDA.test(i.tema.corTopo)) document.documentElement.style.setProperty('--cor-topo', i.tema.corTopo);
      document.title = i.tema.nome;
    } catch (e) {
      setInfo(null);
      if (ehErroDaApi(e) && e.status === 404) setErro({ titulo: 'Totem não encontrado', mensagem: e.mensagem });
      else if (ehErroDaApi(e) && e.status === 409) setErro({ titulo: 'Totem fora do ar', mensagem: e.mensagem });
      else setErro({ titulo: 'Sem conexão', mensagem: 'Não conseguimos falar com a loja. Chame um atendente.' });
    }
  }, []);
  useEffect(() => void ler(), []);

  // Fora do ar ou sem conexão: tenta de novo sozinho (ninguém vai tocar em "tentar de novo" num totem).
  useEffect(() => {
    if (!erro || erro.titulo === 'Totem não encontrado') return;
    const t = setInterval(() => void ler(), esperas.tentarDeNovoMs);
    return () => clearInterval(t);
  }, [erro]);

  async function comecar() {
    if (iniciando) return;
    setIniciando(true);
    try {
      const { token } = await apiTotem.iniciar();
      setCompra({ token, api: criarApiDaCompra(token) });
      window.scrollTo?.(0, 0);
    } catch (e) {
      if (ehErroDaApi(e) && (e.status === 404 || e.status === 409)) void ler();
      else setErro({ titulo: 'Sem conexão', mensagem: 'Não conseguimos começar a compra. Tente de novo ou chame um atendente.' });
    } finally {
      setIniciando(false);
    }
  }

  /** Volta à tela inicial. A compra sem pedido é encerrada na API (o link dela deixa de valer). */
  const recomecar = useCallback(() => {
    setCompra((atual) => {
      atual?.api.encerrar().catch(() => undefined);
      return null;
    });
    setContagem(null);
    document.documentElement.classList.remove('travado');
    document.body.classList.remove('travado');
    window.scrollTo?.(0, 0);
    void ler();
  }, []);

  // Tempo parado: pergunta se o cliente ainda está ali; sem resposta, recomeça.
  const relogio = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!compra) return;
    const armar = () => {
      clearTimeout(relogio.current);
      relogio.current = setTimeout(() => setContagem(esperas.avisoSegundos), esperas.paradoMs);
    };
    // Qualquer toque reinicia o tempo. Com a pergunta aberta, ela só some pelos botões dela.
    armar();
    TOQUES.forEach((t) => document.addEventListener(t, armar, { passive: true, capture: true }));
    return () => {
      clearTimeout(relogio.current);
      TOQUES.forEach((t) => document.removeEventListener(t, armar, { capture: true }));
    };
  }, [compra]);

  useEffect(() => {
    if (contagem === null) return;
    if (contagem <= 0) return recomecar();
    const t = setTimeout(() => setContagem(contagem - 1), 1000);
    return () => clearTimeout(t);
  }, [contagem]);

  if (compra) {
    return (
      <>
        <App key={compra.token} api={compra.api} buscarCep={buscarCep} totem={{ recomecar }} />
        {contagem !== null && (
          <div class="totem-pergunta" role="alertdialog" aria-modal="true" aria-labelledby="totem-pergunta-titulo">
            <div class="totem-pergunta-caixa">
              <h2 id="totem-pergunta-titulo">Ainda está aí?</h2>
              <p>
                Sem toque na tela, a compra recomeça em <strong>{contagem}</strong> {contagem === 1 ? 'segundo' : 'segundos'}.
              </p>
              <button type="button" class="botao primario largo" onClick={() => setContagem(null)}>
                Continuar comprando
              </button>
              <button type="button" class="botao largo" onClick={recomecar}>
                Recomeçar
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  if (erro) {
    return (
      <main class="tela-cheia totem-inicio">
        <h1>{erro.titulo}</h1>
        <p>{erro.mensagem}</p>
      </main>
    );
  }
  if (!info) return <p class="carregando">Carregando…</p>;

  return (
    <main class="totem-inicio" onClick={() => void comecar()}>
      <div class="totem-marca">
        {info.tema.logoUrl ? (
          <img class="totem-logo" src={info.tema.logoUrl} alt="" />
        ) : (
          <span class="totem-logo letra" aria-hidden="true">
            {iniciais(info.tema.nome).slice(0, 1)}
          </span>
        )}
        <strong>{info.tema.nome}</strong>
      </div>
      <h1>
        Faça seu pedido <em>aqui.</em>
      </h1>
      <ol class="totem-passos">
        <li>
          <span>1</span>Escolha os produtos
        </li>
        <li>
          <span>2</span>Informe seu nome e como vai pagar
        </li>
        <li>
          <span>3</span>Pague no caixa e retire
        </li>
      </ol>
      <button type="button" class="botao primario totem-comecar" disabled={iniciando}>
        {iniciando ? 'Abrindo…' : 'Toque para começar'}
      </button>
      {info.impressao && <ConfigurarImpressora impressao={info.impressao} nomeDaLoja={info.tema.nome} nomeDoTotem={info.nome} />}
    </main>
  );
}

/**
 * Impressora direta (USB, serial, Bluetooth): o navegador só deixa usar depois de alguém escolher a impressora com um
 * toque na tela, uma vez. Feito isso, o comprovante sai sozinho a cada pedido. No modo navegador não há o que
 * configurar aqui (a impressora é a padrão do sistema).
 */
function ConfigurarImpressora({ impressao, nomeDaLoja, nomeDoTotem }: { impressao: ImpressaoTotem; nomeDaLoja: string; nomeDoTotem: string }) {
  const impressora = impressoraDireta(impressao.modo);
  const [nome, setNome] = useState<string | null | undefined>(undefined);
  const [aviso, setAviso] = useState('');
  useEffect(() => {
    if (!impressora?.suportado()) return;
    impressora
      .conectada()
      .then(setNome)
      .catch(() => setNome(null));
  }, []);
  if (!impressora) return null;

  // Os toques aqui não começam a compra (a tela inicial inteira é o botão "começar").
  const parar = (e: Event) => e.stopPropagation();
  const modo = NOMES_MODO[impressao.modo as ModoDireto];

  if (!impressora.suportado()) {
    return (
      <div class="totem-impressora erro" onClick={parar}>
        Este navegador não imprime por {modo}. Abra o totem no Google Chrome ou mude a impressão do totem no Kentro Shop.
      </div>
    );
  }

  async function configurar() {
    setAviso('');
    try {
      setNome(await impressora!.conectar());
    } catch (e) {
      setAviso(e instanceof ErroImpressora ? e.message : 'Nenhuma impressora escolhida.');
    }
  }

  async function testar() {
    setAviso('');
    try {
      const teste = {
        loja: nomeDaLoja,
        totem: nomeDoTotem,
        emitidoEm: dataHora(),
        numero: 'TESTE',
        cliente: 'Impressão de teste',
        itens: [{ descricao: '1x Produto de teste', valor: 0 }],
        total: 0,
        pagamento: '',
        retirada: '',
      };
      await impressora!.enviar(comprovanteEscPos(teste, impressao.papelMm));
      setAviso('Teste enviado à impressora.');
    } catch (e) {
      setAviso(e instanceof ErroImpressora ? e.message : 'A impressora não respondeu. Confira se está ligada, com papel e conectada.');
    }
  }

  return (
    <div class={`totem-impressora${nome ? '' : ' erro'}`} onClick={parar}>
      {nome === undefined ? (
        <span>Procurando a impressora…</span>
      ) : nome ? (
        <span>Impressora {modo}: {nome}</span>
      ) : (
        <span>Impressora {modo} não configurada: o comprovante não vai sair.</span>
      )}
      <button type="button" class="botao" onClick={() => void configurar()}>
        {nome ? 'Trocar impressora' : 'Configurar impressora'}
      </button>
      {nome && (
        <button type="button" class="botao" onClick={() => void testar()}>
          Imprimir teste
        </button>
      )}
      {aviso && <small role="status">{aviso}</small>}
    </div>
  );
}
