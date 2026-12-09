import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { CatalogoKentroService, EstadoCatalogoKentro } from '../catalogo-kentro/catalogo-kentro.service';
import { ErroApi } from '../comum/erros';
import { PrismaService } from '../comum/prisma.service';
import { traduzirErroConector } from '../conectores/nucleo/erros';
import { RegistroConectores } from '../conectores/nucleo/registro';
import { FotosService } from './fotos.service';
import { IntegracoesService } from './integracoes.service';

export const OPCOES_SINCRONIZACAO = Symbol('OPCOES_SINCRONIZACAO');

export interface OpcoesSincronizacao {
  /** Liga a rodada periódica (desligada nos testes). */
  automatica: boolean;
}

/** De quanto em quanto tempo a rodada procura cópias vencidas. Cada conector diz a validade da sua. */
const VERIFICAR_A_CADA_MS = 60_000;
/** A atualização parcial pede as alterações desde um pouco antes da última leitura. */
const MARGEM_ALTERACOES_MS = 5 * 60_000;

/**
 * Cópia do catálogo lida pela própria API, para conectores com `sincronizacao` (ex.: banco de dados do ERP).
 * O admin sincroniza pela tela; a rodada automática renova as cópias vencidas, uma loja por vez.
 */
@Injectable()
export class SincronizacaoService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Sincronização');
  private relogio: NodeJS.Timeout | null = null;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registro: RegistroConectores,
    private readonly integracoes: IntegracoesService,
    private readonly copia: CatalogoKentroService,
    private readonly fotos: FotosService,
    @Inject(OPCOES_SINCRONIZACAO) private readonly opcoes: OpcoesSincronizacao,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.opcoes.automatica || !this.sincronizaveis().length) return;
    this.relogio = setInterval(() => void this.rodada(), VERIFICAR_A_CADA_MS);
    this.relogio.unref();
  }

  onApplicationShutdown(): void {
    if (this.relogio) clearInterval(this.relogio);
  }

  /**
   * Lê a fonte e troca a cópia. Falhou: a cópia anterior continua e o motivo fica no estado. Loja com unidades (filiais):
   * a cópia da unidade pedida; sem unidade pedida, todas, uma por vez (devolve o estado da padrão).
   */
  async sincronizar(lojaId: string, { automatica = false, unidadeId }: { automatica?: boolean; unidadeId?: string } = {}): Promise<EstadoCatalogoKentro> {
    const unidades = unidadeId ? [unidadeId] : await this.integracoes.idsDasUnidades(lojaId);
    if (unidades.length <= 1) return this.sincronizarUma(lojaId, unidades[0], automatica);
    let primeiroErro: unknown = null;
    for (const id of unidades) {
      try {
        await this.sincronizarUma(lojaId, id, automatica);
      } catch (e) {
        primeiroErro ??= e;
      }
    }
    if (primeiroErro) throw primeiroErro;
    return this.copia.estado(lojaId, unidades[0]);
  }

  private async sincronizarUma(lojaId: string, unidadeId: string | undefined, automatica: boolean): Promise<EstadoCatalogoKentro> {
    const { conector, ctx, unidade } = await this.integracoes.contexto(lojaId, unidadeId);
    if (!conector.sincronizacao || !conector.lerCatalogoCompleto) {
      throw new ErroApi(409, 'SEM_SINCRONIZACAO', `O catálogo da ${conector.nome} é lido ao vivo: não há o que sincronizar.`);
    }
    const lote = await this.copia.travar(lojaId, unidade);
    try {
      const catalogo = await conector.lerCatalogoCompleto(ctx);
      // A fonte não tem as fotos: vão as já copiadas do FTP (a leitura do FTP tem o seu próprio ritmo).
      if (conector.fotosFtp) await this.fotos.aplicarNoCatalogo(ctx.credenciais, catalogo);
      await this.copia.trocar(lojaId, lote, catalogo, { automatica, unidade });
    } catch (e) {
      const erro = traduzirErroConector(e);
      if (erro.codigo === 'ERRO_INTERNO') this.logger.error(`Loja ${lojaId}: ${e instanceof Error ? e.stack : String(e)}`);
      await this.copia.falhou(lojaId, lote, erro.mensagem, unidade);
      throw erro;
    }
    return this.copia.estado(lojaId, unidade);
  }

  /**
   * Atualização parcial (conectores com atualizacao): pede à fonte só o que mudou desde a última leitura que deu
   * certo e troca esses produtos na cópia (da unidade, na loja com unidades). Sem cópia completa ainda, não faz nada.
   */
  async atualizar(lojaId: string, unidadeId?: string): Promise<{ atualizados: number } | null> {
    const { conector, ctx, unidade } = await this.integracoes.contexto(lojaId, unidadeId);
    if (!conector.atualizacao || !conector.lerAlteracoes) return null;
    const lote = await this.copia.travar(lojaId, unidade);
    try {
      const c = await this.prisma.catalogoKentro.findUnique({ where: { lojaId_unidade: { lojaId, unidade } }, select: { sincronizadoEm: true, alteracoesEm: true } });
      const base = Math.max(c?.sincronizadoEm?.getTime() ?? 0, c?.alteracoesEm?.getTime() ?? 0);
      if (!base) {
        await this.copia.alteracoesFalharam(lojaId, lote, unidade);
        return null;
      }
      // Um pouco antes da última leitura: o relógio do ERP pode estar atrás do nosso, e repetir um produto não faz mal.
      const alterados = await conector.lerAlteracoes(ctx, new Date(base - MARGEM_ALTERACOES_MS));
      return await this.copia.atualizar(lojaId, lote, alterados, unidade);
    } catch (e) {
      await this.copia.alteracoesFalharam(lojaId, lote, unidade);
      throw traduzirErroConector(e);
    }
  }

  /** Estado da cópia da unidade pedida (ou da padrão; "" na loja sem unidades). */
  async estado(lojaId: string, unidadeId?: string): Promise<EstadoCatalogoKentro> {
    return this.copia.estado(lojaId, await this.integracoes.chaveDoCatalogo(lojaId, unidadeId));
  }

  /**
   * Renova as cópias vencidas (de cada unidade, na loja com unidades) e, depois, as fotos vencidas. Depois de uma
   * falha, espera o mesmo intervalo antes de tentar de novo.
   */
  async rodada(agora = Date.now()): Promise<void> {
    if (this.rodando) return;
    this.rodando = true;
    try {
      const conectores = new Map(this.sincronizaveis().map((c) => [c.id, c]));
      const lojas = await this.prisma.integracao.findMany({
        where: { plataforma: { in: [...conectores.keys()] }, loja: { status: { not: 'bloqueada' } } },
        select: {
          lojaId: true,
          plataforma: true,
          loja: {
            select: {
              catalogoKentro: {
                select: { unidade: true, sincronizadoEm: true, ultimoErroEm: true, alteracoesEm: true, alteracoesErroEm: true, fotosSincronizadasEm: true, fotosErroEm: true },
              },
              unidades: { select: { id: true }, orderBy: [{ padrao: 'desc' }, { criadoEm: 'asc' }] },
            },
          },
        },
      });
      const vencida = (minutos: number, ...datas: (Date | null | undefined)[]) => agora - Math.max(0, ...datas.map((d) => d?.getTime() ?? 0)) >= minutos * 60_000;
      for (const { lojaId, plataforma, loja } of lojas) {
        const conector = conectores.get(plataforma)!;
        const copias = new Map(loja.catalogoKentro.map((c) => [c.unidade, c]));
        // Loja com unidades: uma cópia por unidade; sem unidade cadastrada, nada a copiar ainda.
        const unidades = conector.camposDeUnidade ? loja.unidades.map((u) => u.id) : [''];
        for (const unidade of unidades) {
          const c = copias.get(unidade);
          const rotulo = unidade ? `Loja ${lojaId}, unidade ${unidade}` : `Loja ${lojaId}`;
          if (vencida(conector.sincronizacao!.minutos, c?.sincronizadoEm, c?.ultimoErroEm)) {
            try {
              await this.sincronizarUma(lojaId, unidade || undefined, true);
            } catch (e) {
              this.logger.warn(`${rotulo}: ${traduzirErroConector(e).mensagem}`);
            }
          } else if (conector.atualizacao && c?.sincronizadoEm && vencida(conector.atualizacao.minutos, c.sincronizadoEm, c.alteracoesEm, c.alteracoesErroEm)) {
            try {
              await this.atualizar(lojaId, unidade || undefined);
            } catch (e) {
              const erro = traduzirErroConector(e);
              if (erro.codigo !== 'SINCRONIZANDO') this.logger.warn(`${rotulo}, alterações: ${erro.mensagem}`);
            }
          }
        }
        // As fotos são da loja (a mesma pasta para todas as unidades): o estado fica na linha sem unidade.
        const f = copias.get('');
        if (conector.fotosFtp && vencida(conector.fotosFtp.minutos, f?.fotosSincronizadasEm, f?.fotosErroEm)) {
          try {
            await this.fotos.sincronizar(lojaId);
          } catch (e) {
            const erro = traduzirErroConector(e);
            if (erro.codigo !== 'SEM_FTP') this.logger.warn(`Loja ${lojaId}, fotos: ${erro.mensagem}`);
          }
        }
      }
    } catch (e) {
      this.logger.error(`Rodada de sincronização falhou: ${String(e)}`);
    } finally {
      this.rodando = false;
    }
  }

  private sincronizaveis() {
    return this.registro.listar().filter((c) => c.sincronizacao && c.lerCatalogoCompleto);
  }
}
