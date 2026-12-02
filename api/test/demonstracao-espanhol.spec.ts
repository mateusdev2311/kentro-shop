import { TRADUCOES_ES } from '../src/conectores/demonstracao/espanhol';
import { NICHOS } from '../src/conectores/demonstracao/nichos';

// O link da demonstração em espanhol: cada ramo precisa da tradução de tudo que o cliente lê. O que faltar sai em
// português no meio do catálogo em espanhol.

describe('demonstração em espanhol', () => {
  describe.each(NICHOS.map((n) => [n.id, n] as const))('%s', (_id, nicho) => {
    const tr = TRADUCOES_ES[nicho.id];

    it('tem tradução do ramo e da loja', () => {
      expect(tr).toBeDefined();
      expect(tr.nome).toBeTruthy();
      expect(tr.loja.nome).toBeTruthy();
      expect(tr.loja.tituloDestaque).toBeTruthy();
      expect(tr.loja.boasVindas).toBeTruthy();
      expect(tr.loja.vitrineTitulo).toBeTruthy();
    });

    it('traduz cada banner, na mesma ordem', () => {
      expect(tr.banners).toHaveLength(nicho.banners.length);
      for (const b of tr.banners) {
        expect(b.titulo).toBeTruthy();
        expect(b.subtitulo).toBeTruthy();
      }
    });

    it('traduz cada categoria e nenhuma a mais', () => {
      const ids = nicho.categorias.map((c) => c.id);
      for (const id of ids) expect(tr.categorias[id]).toBeTruthy();
      expect(Object.keys(tr.categorias).sort()).toEqual([...ids].sort());
    });

    it('traduz cada produto e nenhum a mais', () => {
      const ids = nicho.produtos.map((p) => p.id);
      expect(Object.keys(tr.produtos).sort()).toEqual([...ids].sort());
      for (const p of nicho.produtos) {
        const t = tr.produtos[p.id];
        expect(t?.nome).toBeTruthy();
        expect(t?.descricao).toBeTruthy();
        if (p.descricaoCurta) expect(t.descricaoCurta).toBeTruthy();
        if (p.regras?.selo) expect(t.selo).toBeTruthy();
      }
    });

    it('traduz o atributo de todo produto com variações, e só variações que existem', () => {
      for (const p of nicho.produtos) {
        const t = tr.produtos[p.id];
        if (p.variacoes.length) expect({ id: p.id, atributo: t.atributo }).toEqual({ id: p.id, atributo: expect.any(String) });
        const ids = new Set(p.variacoes.map((v) => v.id));
        for (const id of Object.keys(t.variacoes ?? {})) expect({ produto: p.id, variacao: id, existe: ids.has(id) }).toMatchObject({ existe: true });
      }
    });

    it('traduz os textos desenhados nas imagens', () => {
      for (const p of nicho.produtos) {
        const t = tr.produtos[p.id];
        if (p.visual.rotulo) expect({ id: p.id, rotulo: t.rotulo }).toEqual({ id: p.id, rotulo: expect.any(String) });
        if (p.visual.detalhe) expect({ id: p.id, detalhe: t.detalhe }).toEqual({ id: p.id, detalhe: expect.any(String) });
      }
    });
  });
});
