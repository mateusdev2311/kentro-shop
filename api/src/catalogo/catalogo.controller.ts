import { Controller, Get, Param, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { MAX_VITRINE_INICIAL } from '../config-loja/config-loja.service';
import { FiltroErrosConector } from '../conectores/nucleo/filtro';
import { Produto } from '../contratos/modelo';
import { ChaveLojaGuard, Papel, RequisicaoDaLoja } from '../lojas/chave-loja.guard';
import { existeNicho } from '../conectores/demonstracao/nichos';
import { CatalogoService } from './catalogo.service';

/** Ramo da demonstração vindo da URL: só um dos conhecidos (qualquer outro valor é ignorado). */
const nichoDaConsulta = (nicho?: string) => (existeNicho(nicho) ? nicho!.trim() : null);

/** Número vindo da URL (id de usuário ou de fila da Kentro); qualquer outra coisa vale como ausente. */
const numeroDaConsulta = (v?: string): number | null => (v && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : null);

/** Atendente e fila do atendimento vindos da URL (o painel manda os do atendimento): escolhem a filial. */
const localDaConsulta = (atendente?: string, fila?: string) => ({ atendenteId: numeroDaConsulta(atendente), fila: numeroDaConsulta(fila) });

/** Catálogo da loja para as extensões (prévia na aba Integração e painel do atendente). */
@Controller('v1/loja/catalogo')
@UseGuards(ChaveLojaGuard)
@UseFilters(FiltroErrosConector)
@Papel('atendimento')
export class CatalogoController {
  constructor(private readonly catalogo: CatalogoService) {}

  /**
   * `nicho`: só na demonstração, o ramo de loja escolhido no painel (ignorado nas outras plataformas). `atendente` e
   * `fila`: o atendente (id de usuário) e a fila da Kentro do atendimento, que escolhem a unidade (filial) na loja com
   * unidades (o atendente primeiro; a fila é a reserva).
   */
  @Get('categorias')
  async categorias(@Req() req: RequisicaoDaLoja, @Query('nicho') nicho?: string, @Query('atendente') atendente?: string, @Query('fila') fila?: string) {
    const unidadeId = await this.catalogo.unidadeDoLocal(req.loja.id, localDaConsulta(atendente, fila));
    return this.catalogo.listarCategorias(req.loja.id, nichoDaConsulta(nicho), unidadeId);
  }

  @Get('produtos')
  async produtos(
    @Req() req: RequisicaoDaLoja,
    @Query('busca') busca?: string,
    @Query('categoria') categoria?: string,
    @Query('pagina') pagina?: string,
    @Query('nicho') nicho?: string,
    @Query('atendente') atendente?: string,
    @Query('fila') fila?: string,
  ) {
    const numero = Math.max(1, Math.min(Number.parseInt(pagina ?? '1', 10) || 1, 500));
    const unidadeId = await this.catalogo.unidadeDoLocal(req.loja.id, localDaConsulta(atendente, fila));
    return this.catalogo.listarProdutos(
      req.loja.id,
      {
        busca: busca?.trim().slice(0, 100) || undefined,
        categoriaId: categoria?.trim().slice(0, 50) || undefined,
        pagina: numero,
      },
      nichoDaConsulta(nicho),
      unidadeId,
    );
  }

  /** Os produtos escolhidos para a vitrine inicial, de uma vez (a tela do admin precisa dos nomes). Inexistente fica de fora. */
  @Get('produtos-por-id')
  async produtosPorId(@Req() req: RequisicaoDaLoja, @Query('ids') ids?: string): Promise<Produto[]> {
    const lista = (ids ?? '').split(',').map((id) => id.trim().slice(0, 100)).filter(Boolean).slice(0, MAX_VITRINE_INICIAL);
    if (!lista.length) return [];
    const mapa = await this.catalogo.obterVarios(req.loja.id, lista);
    return lista.map((id) => mapa.get(id) ?? null).filter((p): p is Produto => !!p);
  }

  @Get('produtos/:id')
  async produto(@Req() req: RequisicaoDaLoja, @Param('id') id: string, @Query('atendente') atendente?: string, @Query('fila') fila?: string) {
    const unidadeId = await this.catalogo.unidadeDoLocal(req.loja.id, localDaConsulta(atendente, fila));
    return this.catalogo.obterProduto(req.loja.id, id.trim().slice(0, 100), unidadeId);
  }
}
