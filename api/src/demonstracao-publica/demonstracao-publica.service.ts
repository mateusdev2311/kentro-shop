import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigApp, CONFIG_APP } from '../comum/config';
import { PrismaService } from '../comum/prisma.service';
import { Idioma } from '../conectores/demonstracao/espanhol/aplicar';
import { existeNicho } from '../conectores/demonstracao/nichos';
import { IntegracoesService } from '../integracoes/integracoes.service';
import { SessoesService } from '../sessoes/sessoes.service';

// Link público de demonstração, para campanhas: a Kentro manda um carrossel em que cada cartão abre
// /demo/<ramo> (português) ou /demo/es/<ramo> (espanhol). Cada visita ganha um carrinho próprio na loja de
// demonstração (DEMO_LOJA_ID) e cai no catálogo daquele ramo, no idioma do link. Quem toca de novo no mesmo
// cartão volta para o mesmo carrinho (o token fica num cookie), para não criar uma sessão a cada toque.

/** chatId das sessões abertas pelo link público: não há conversa por trás, só marca a origem. */
export const CHAT_DEMONSTRACAO = 'demo:';
const ATENDENTE = 'Demonstração (link público)';

@Injectable()
export class DemonstracaoPublicaService {
  constructor(
    @Inject(CONFIG_APP) private readonly config: ConfigApp,
    private readonly prisma: PrismaService,
    private readonly integracoes: IntegracoesService,
    private readonly sessoes: SessoesService,
  ) {}

  /** Ramo do link (desconhecido ou ausente = o padrão da loja de demonstração); null = demonstração indisponível. */
  async ramo(pedido: string | undefined): Promise<string | null> {
    const lojaId = this.config.demonstracao?.lojaId;
    const demo = lojaId ? await this.integracoes.ramosDaDemonstracao(lojaId).catch(() => null) : null;
    if (!demo) return null;
    return pedido && existeNicho(pedido) ? pedido : demo.padrao;
  }

  /**
   * Token do catálogo para o visitante: o do cookie, se ainda for um carrinho aberto deste ramo e idioma; senão,
   * um carrinho novo. Chamar só depois de `ramo()` confirmar que a demonstração está disponível.
   */
  async token(nicho: string, idioma: Idioma, doCookie?: string): Promise<string> {
    const lojaId = this.config.demonstracao!.lojaId;
    if (doCookie) {
      const anterior = await this.prisma.sessao.findFirst({
        where: {
          token: doCookie,
          lojaId,
          nicho,
          idioma: idioma === 'es' ? 'es' : null,
          chatId: { startsWith: CHAT_DEMONSTRACAO },
          status: { in: ['link_enviado', 'navegando'] },
          expiraEm: { gt: new Date() },
        },
        select: { token: true },
      });
      if (anterior) return anterior.token;
    }
    const { sessao } = await this.sessoes.criarOuReaproveitar(
      lojaId,
      { chatId: `${CHAT_DEMONSTRACAO}${randomUUID()}` },
      ATENDENTE,
      { nicho, ...(idioma === 'es' ? { idioma } : {}) },
    );
    return sessao.url.split('/c/')[1];
  }
}
