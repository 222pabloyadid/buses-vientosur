const express = require("express");
const multer = require("multer");
const sharp = require("sharp");
const crypto = require("crypto");
const { Preference } = require("mercadopago");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype));
  }
});

module.exports = function crearBannersPublicos(db, mpClient) {
  const router = express.Router();
  const storage = db.storage.from("clasificados-fotos");

  router.get("/planes", async (req, res) => {
    const { data, error } = await db
      .from("clasificados_banners_planes")
      .select("id,codigo,nombre,ubicacion,precio_mensual,precio_quincenal")
      .eq("activo", true)
      .order("codigo");

    if (error) {
      console.error(error);
      return res.status(500).json({ ok: false });
    }

    res.json({ ok: true, planes: data || [] });
  });

  router.post("/preferencia", upload.single("imagen"), async (req, res) => {
    let rutaImagen = null;
    let pedidoId = null;

    try {
      const nombre = String(req.body.nombre || "").trim();
      const enlace = String(req.body.enlace || "").trim();
      const codigo = String(req.body.espacio || "").trim();
      const duracion = Number(req.body.duracion);

      if (
        nombre.length < 2 ||
        nombre.length > 100 ||
        !["pequeno", "mediano", "principal", "categoria"].includes(codigo) ||
        ![15, 30].includes(duracion) ||
        !req.file
      ) {
        return res.status(400).json({
          ok: false,
          mensaje: "Completa los datos y selecciona una imagen válida."
        });
      }

      if (enlace) {
        let url;
        try { url = new URL(enlace); } catch { url = null; }
        if (!url || !["http:", "https:"].includes(url.protocol)) {
          return res.status(400).json({
            ok: false,
            mensaje: "El enlace debe comenzar con https:// o http://."
          });
        }
      }

      const { data: plan, error: errorPlan } = await db
        .from("clasificados_banners_planes")
        .select("*")
        .eq("codigo", codigo)
        .eq("activo", true)
        .single();

      if (errorPlan || !plan) {
        return res.status(400).json({
          ok: false,
          mensaje: "Este espacio publicitario no está disponible."
        });
      }

      const monto = Number(
        duracion === 30 ? plan.precio_mensual : plan.precio_quincenal
      );

      if (!Number.isSafeInteger(monto) || monto <= 0) {
        return res.status(400).json({
          ok: false,
          mensaje: "El precio de este espacio no es válido."
        });
      }

      const imagen = await sharp(req.file.buffer)
        .rotate()
        .resize({
          width: 1600,
          height: 700,
          fit: "inside",
          withoutEnlargement: true
        })
        .webp({ quality: 85 })
        .toBuffer();

      rutaImagen = "banners/" + crypto.randomUUID() + ".webp";

      const { error: errorSubida } = await storage.upload(
        rutaImagen,
        imagen,
        { contentType: "image/webp", upsert: false }
      );

      if (errorSubida) throw errorSubida;

      const { data: urlImagen } = storage.getPublicUrl(rutaImagen);

      const { data: pedido, error: errorPedido } = await db
        .from("clasificados_banners_pedidos")
        .insert({
          nombre_anunciante: nombre,
          espacio: codigo,
          plan_id: plan.id,
          duracion_dias: duracion,
          monto,
          imagen_url: urlImagen.publicUrl,
          enlace: enlace || null,
          estado: "pendiente"
        })
        .select("id")
        .single();

      if (errorPedido) throw errorPedido;
      pedidoId = pedido.id;

      const referencia = JSON.stringify({
        tipo_pago: "clasificados_banner",
        pedido_id: pedido.id,
        monto
      });

      const preference = new Preference(mpClient);

      const respuesta = await preference.create({
        body: {
          items: [{
            title: plan.nombre + " - " + duracion + " días",
            quantity: 1,
            unit_price: monto,
            currency_id: "CLP"
          }],
          external_reference: referencia,
          notification_url: "https://buses-vientosur.onrender.com/webhook",
          back_urls: {
            success: "https://busesvientosur.cl/clasificados/?pago=exitoso",
            failure: "https://busesvientosur.cl/clasificados/?pago=fallido",
            pending: "https://busesvientosur.cl/clasificados/?pago=pendiente"
          },
          auto_return: "approved"
        }
      });

      res.json({
        ok: true,
        init_point: respuesta.init_point
      });

    } catch (error) {
      console.error("ERROR CONTRATANDO BANNER:", error);

      if (pedidoId) {
        await db.from("clasificados_banners_pedidos")
          .delete().eq("id", pedidoId);
      }

      if (rutaImagen) {
        await storage.remove([rutaImagen]);
      }

      res.status(500).json({
        ok: false,
        mensaje: "No se pudo preparar el pago. Intenta nuevamente."
      });
    }
  });

  return router;
};
