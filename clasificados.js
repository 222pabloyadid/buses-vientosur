const express = require("express");

module.exports = function (app, supabase) {
  const router = express.Router();
  router.use(express.json());

  function errorServidor(res, error) {
    console.error("CLASIFICADOS:", error.message);
    return res.status(500).json({ ok: false, mensaje: "No se pudo procesar la solicitud." });
  }

  router.get("/categorias", async (req, res) => {
    try {
      const { data, error } = await supabase.from("clasificados_categorias").select("id,nombre,slug,icono").eq("activa", true).order("orden");
      if (error) return errorServidor(res, error);
      res.json({ ok: true, categorias: data });
    } catch (error) { return errorServidor(res, error); }
  });

  router.get("/publicaciones", async (req, res) => {
    try {
      const busqueda = String(req.query.buscar || "").trim().slice(0, 100);
      const categoria = String(req.query.categoria || "").trim();
      const limite = Math.min(Math.max(Number(req.query.limite) || 24, 1), 50);
      let consulta = supabase.from("clasificados_publicaciones").select("id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,created_at,categoria_id").eq("estado", "publicado").order("destacada", { ascending: false }).order("created_at", { ascending: false }).limit(limite);
      if (busqueda) consulta = consulta.ilike("titulo", "%" + busqueda + "%");
      if (categoria) consulta = consulta.eq("categoria_id", categoria);
      const { data, error } = await consulta;
      if (error) return errorServidor(res, error);
      res.json({ ok: true, publicaciones: data });
    } catch (error) { return errorServidor(res, error); }
  });

  router.get("/publicidad", async (req, res) => {
    try {
      const ahora = new Date().toISOString();
      const { data, error } = await supabase.from("clasificados_publicidad").select("id,nombre,imagen_url,enlace,ubicacion").eq("activa", true).lte("inicio", ahora).gte("termino", ahora);
      if (error) return errorServidor(res, error);
      res.json({ ok: true, publicidad: data });
    } catch (error) { return errorServidor(res, error); }
  });

  app.use("/api/clasificados", router);
};
