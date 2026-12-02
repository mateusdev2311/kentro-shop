import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module';
import { LojasModule } from '../lojas/lojas.module';
import { SessoesModule } from '../sessoes/sessoes.module';
import { LinkCampanhaPublicoController, LinksCampanhaAdminController } from './links-campanha.controller';
import { LinksCampanhaService } from './links-campanha.service';

@Module({
  imports: [LojasModule, CatalogoModule, SessoesModule],
  controllers: [LinksCampanhaAdminController, LinkCampanhaPublicoController],
  providers: [LinksCampanhaService],
})
export class LinksCampanhaModule {}
