const express = require("express");
const instalarSesionesAdmin = require("./admin-sesiones");

module.exports = function crearAdminBanners(db) {
  const router = express.Router();

  instalarSesionesAdmin(router, db);

  // Consultar espacios y precios
  router.get("/planes", async (req, res) => {
    try {
      const { data, error } = await db
        .from("clasificados_banners_planes")
        .select("*")
        .order("codigo", { ascending: true });

      if (error) throw error;
      res.json({ ok: true, planes: data || [] });
    } catch (error) {
      console.error("ERROR CONSULTANDO PLANES DE BANNERS:", error);
      res.status(500).json({ ok: false, mensaje: "No se pudieron cargar los precios." });
    }
  });

  // Modificar precios y disponibilidad
  router.put("/planes/:id", async (req, res) => {
    try {
      const mensual = Number(req.body?.precio_mensual);
      const quincenal = Number(req.body?.precio_quincenal);
      const nombre = String(req.body?.nombre || "").trim();
      const activo = req.body?.activo;

      if (
        !Number.isSafeInteger(mensual) || mensual < 0 ||
        !Number.isSafeInteger(quincenal) || quincenal < 0 ||
        !nombre || nombre.length > 100 ||
        typeof activo !== "boolean"
      ) {
        return res.status(400).json({
          ok: false,
          mensaje: "Revisa los precios, nombre y disponibilidad."
        });
      }

      const { data, error } = await db
        .from("clasificados_banners_planes")
        .update({
          nombre,
          precio_mensual: mensual,
          precio_quincenal: quincenal,
          activo,
          updated_at: new Date().toISOString()
        })
        .eq("id", req.params.id)
        .select("*")
        .single();

      if (error) throw error;
      res.json({ ok: true, plan: data });
    } catch (error) {
      console.error("ERROR ACTUALIZANDO PLAN DE BANNER:", error);
      res.status(500).json({ ok: false, mensaje: "No se pudo guardar el precio." });
    }
  });

  // Consultar banners contratados
  router.get("/publicidad", async (req, res) => {
    try {
      const { data, error } = await db
        .from("clasificados_publicidad")
        .select("*")
        .order("nombre", { ascending: true });

      if (error) throw error;
      res.json({ ok: true, publicidad: data || [] });
    } catch (error) {
      console.error("ERROR CONSULTANDO BANNERS:", error);
      res.status(500).json({ ok: false, mensaje: "No se pudieron cargar los banners." });
    }
  });

  // Activar o desactivar manualmente un banner
  router.patch("/publicidad/:id/estado", async (req, res) => {
    try {
      if (typeof req.body?.activa !== "boolean") {
        return res.status(400).json({ ok: false, mensaje: "Estado inválido." });
      }

      const { data, error } = await db
        .from("clasificados_publicidad")
        .update({ activa: req.body.activa })
        .eq("id", req.params.id)
        .select("id,activa")
        .single();

      if (error) throw error;
      res.json({ ok: true, banner: data });
    } catch (error) {
      console.error("ERROR CAMBIANDO ESTADO DE BANNER:", error);
      res.status(500).json({ ok: false, mensaje: "No se pudo cambiar el estado." });
    }
  });

  return router;
};
