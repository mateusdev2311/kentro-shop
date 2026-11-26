import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module';
import { IntegracoesModule } from '../integracoes/integracoes.module';
import { LojasModule } from '../lojas/lojas.module';
import { SessoesModule } from '../sessoes/sessoes.module';
import { CarrosselController, WhatsappMetaController } from './whatsapp-meta.controller';
import { WhatsappMetaService } from './whatsapp-meta.service';

@Module({
  imports: [LojasModule, CatalogoModule, SessoesModule, IntegracoesModule],
  controllers: [WhatsappMetaController, CarrosselController],
  providers: [WhatsappMetaService],
  exports: [WhatsappMetaService],
})
export class WhatsappMetaModule {}
