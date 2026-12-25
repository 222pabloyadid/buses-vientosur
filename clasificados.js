const express = require("express");
const { createClient } = require("@supabase/supabase-js");

module.exports = function (app, supabase) {
  const router = express.Router();
  router.use(express.json({ limit: "1mb" }));

  function clienteAuth() {
    return createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_KEY,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      }
    );
  }

  function errorServidor(res, error) {
    console.error("CLASIFICADOS:", error.message);
    return res.status(500).json({
      ok: false,
      mensaje: "No se pudo procesar la solicitud."
    });
  }

  router.post("/registro", async (req, res) => {
    try {
      const { nombre, telefono, correo, password } = req.body || {};

      if (
        typeof nombre !== "string" ||
        nombre.trim().length < 3 ||
        nombre.trim().length > 100 ||
        typeof telefono !== "string" ||
        !/^\+?[0-9 ]{8,16}$/.test(telefono.trim()) ||
        typeof correo !== "string" ||
        correo.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo.trim()) ||
        typeof password !== "string" ||
        password.length < 10 ||
        password.length > 128
      ) {
        return res.status(400).json({
          ok: false,
          mensaje: "Revisa tus datos. La contraseña debe tener al menos 10 caracteres."
        });
      }

      const auth = clienteAuth();

      const { data, error } = await auth.auth.signUp({
        email: correo.trim().toLowerCase(),
        password,
        options: {
          emailRedirectTo: "https://busesvientosur.cl/clasificados/vendedor/",
          data: {
            nombre: nombre.trim(),
            telefono: telefono.trim(),
            tipo_cuenta: "vendedor_clasificados"
          }
        }
      });

      if (error) {
        return res.status(400).json({
          ok: false,
          mensaje: "No se pudo crear la cuenta. Revisa el correo o intenta iniciar sesión."
        });
      }

      if (data.session && data.user) {
        const { error: perfilError } = await auth
          .from("clasificados_vendedores")
          .upsert({
            id: data.user.id,
            nombre: nombre.trim(),
            telefono: telefono.trim()
          }, { onConflict: "id" });

        if (perfilError) return errorServidor(res, perfilError);
      }

      return res.status(201).json({
        ok: true,
        mensaje: data.session
          ? "Tu cuenta de vendedor fue creada."
          : "Te enviamos un correo para confirmar tu cuenta. Después podrás iniciar sesión."
      });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  router.post("/login", async (req, res) => {
    try {
      const { correo, password } = req.body || {};

      if (
        typeof correo !== "string" ||
        correo.length > 254 ||
        typeof password !== "string" ||
        password.length < 1 ||
        password.length > 128
      ) {
        return res.status(400).json({
          ok: false,
          mensaje: "Datos de acceso inválidos."
        });
      }

      const auth = clienteAuth();

      const { data, error } = await auth.auth.signInWithPassword({
        email: correo.trim().toLowerCase(),
        password
      });

      if (error || !data.session || !data.user) {
        return res.status(401).json({
          ok: false,
          mensaje: "Revisa tu correo, contraseña y confirmación de cuenta."
        });
      }

      const { data: perfil, error: perfilError } = await auth
        .from("clasificados_vendedores")
        .select("id,nombre,telefono,comuna")
        .eq("id", data.user.id)
        .maybeSingle();

      if (perfilError) return errorServidor(res, perfilError);

      let vendedor = perfil;

    if (!vendedor) {
      const metadata = data.user.user_metadata || {};
      const nombre = String(metadata.nombre || "").trim() || "Vendedor";
      const telefono = String(metadata.telefono || "").trim() || null;

      const { data: nuevoPerfil, error: crearError } = await auth
        .from("clasificados_vendedores")
        .insert({ id: data.user.id, nombre, telefono })
        .select("id,nombre,telefono,comuna")
        .single();

      if (crearError) return errorServidor(res, crearError);
      vendedor = nuevoPerfil;
    }

    return res.json({
      ok: true,
      token: data.session.access_token,
      vendedor
    });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  router.get("/categorias", async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("clasificados_categorias")
        .select("id,nombre,slug,icono")
        .eq("activa", true)
        .order("orden");

      if (error) return errorServidor(res, error);
      res.json({ ok: true, categorias: data });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  router.get("/publicaciones", async (req, res) => {
    try {
      const busqueda = String(req.query.buscar || "").trim().slice(0, 100);
      const categoria = String(req.query.categoria || "").trim();
      const limite = Math.min(Math.max(Number(req.query.limite) || 24, 1), 50);

      let consulta = supabase
        .from("clasificados_publicaciones")
        .select("id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,created_at,categoria_id")
        .eq("estado", "publicado")
        .order("destacada", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limite);

      if (busqueda) consulta = consulta.ilike("titulo", "%" + busqueda + "%");
      if (categoria) consulta = consulta.eq("categoria_id", categoria);

      const { data, error } = await consulta;
      if (error) return errorServidor(res, error);

      res.json({ ok: true, publicaciones: data });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  router.get("/publicidad", async (req, res) => {
    try {
      const ahora = new Date().toISOString();
      const { data, error } = await supabase
        .from("clasificados_publicidad")
        .select("id,nombre,imagen_url,enlace,ubicacion")
        .eq("activa", true)
        .lte("inicio", ahora)
        .gte("termino", ahora);

      if (error) return errorServidor(res, error);
      res.json({ ok: true, publicidad: data });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  app.use("/api/clasificados", router);
};
