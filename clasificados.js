const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const multer = require("multer");
const ffmpegPath = require("ffmpeg-static");
const ffprobePath = require("ffprobe-static").path;
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

module.exports = function (app, supabase, mpClient, Preference, supabaseAdmin) {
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

  function normalizarTelefonoChile(valor) {
    const digitos = String(valor || '').replace(/\D/g, '');
    let numero = digitos;
    if (numero.startsWith('56')) numero = numero.slice(2);
    if (numero.startsWith('9') && numero.length === 9) return '+56' + numero;
    return null;
  }

  function errorServidor(res, error) {
    console.error("CLASIFICADOS:", { message: error.message, code: error.code, details: error.details, hint: error.hint });
    return res.status(500).json({
      ok: false,
      mensaje: "No se pudo procesar la solicitud."
    });
  }

  router.post("/registro", async (req, res) => {
    try {
      const { nombre, telefono, correo, password } = req.body || {};
      const telefonoChile = normalizarTelefonoChile(telefono);

      if (
        typeof nombre !== "string" ||
        nombre.trim().length < 3 ||
        nombre.trim().length > 100 ||
        typeof telefono !== "string" ||
        !telefonoChile ||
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
            telefono: telefonoChile,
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
      const telefono = normalizarTelefonoChile(metadata.telefono);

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

  async function autenticarVendedor(req, res) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    res.status(401).json({ ok: false, mensaje: "Inicia sesión nuevamente." });
    return null;
  }

  const auth = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_KEY,
    {
      global: { headers: { Authorization: "Bearer " + token } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    }
  );

  const { data, error } = await auth.auth.getUser(token);
  if (error || !data.user) {
    res.status(401).json({ ok: false, mensaje: "Sesión inválida o vencida." });
    return null;
  }

  return { auth, user: data.user };
}



  // ===== VIDEOS PAGADOS DE CLASIFICADOS =====
  const PRECIO_VIDEO = 1;
  const BUCKET_VIDEOS = "clasificados-videos";

  router.post("/videos/preferencia", async (req, res) => {
    try {
      const sesion = await autenticarVendedor(req, res);
      if (!sesion) return;

      if (!supabaseAdmin) {
        return res.status(500).json({ok:false,mensaje:"Administración no configurada."});
      }

      const publicacionId = String(req.body?.publicacion_id || "").trim();
      if (!publicacionId) {
        return res.status(400).json({ok:false,mensaje:"Publicación inválida."});
      }

      const {data:aviso,error:errorAviso} = await sesion.auth
        .from("clasificados_publicaciones")
        .select("id,titulo,estado")
        .eq("id",publicacionId)
        .eq("vendedor_id",sesion.user.id)
        .maybeSingle();

      if(errorAviso) return errorServidor(res,errorAviso);
      if(!aviso || aviso.estado !== "publicado") {
        return res.status(404).json({ok:false,mensaje:"Aviso no disponible."});
      }

      const {data:existente,error:errorExistente} = await supabaseAdmin
        .from("clasificados_videos")
        .select("id,estado,preferencia_url,vendedor_id")
        .eq("publicacion_id",aviso.id)
        .maybeSingle();

      if(errorExistente) return errorServidor(res,errorExistente);

      if(existente && existente.vendedor_id !== sesion.user.id) {
        return res.status(403).json({ok:false,mensaje:"No autorizado."});
      }

      if(existente && ["pagado","publicado"].includes(existente.estado)) {
        return res.status(409).json({ok:false,mensaje:"Esta publicación ya tiene un video contratado."});
      }

      if(existente?.estado === "pendiente" && existente.preferencia_url) {
        return res.json({ok:true,init_point:existente.preferencia_url});
      }

      let videoId = existente?.id;

      if(!existente) {
        const {data:nuevo,error:errorNuevo} = await supabaseAdmin
          .from("clasificados_videos")
          .insert({
            publicacion_id:aviso.id,
            vendedor_id:sesion.user.id,
            monto:PRECIO_VIDEO,
            estado:"pendiente"
          })
          .select("id")
          .single();

        if(errorNuevo) return errorServidor(res,errorNuevo);
        videoId = nuevo.id;
      }

      const referencia = JSON.stringify({
        tipo_pago:"clasificados_video",
        vendedor_id:sesion.user.id,
        publicacion_id:aviso.id,
        video_id:videoId,
        monto:PRECIO_VIDEO
      });

      const preferenceClient = new Preference(mpClient);
      const respuesta = await preferenceClient.create({
        body:{
          items:[{
            title:"Video para publicación - Clasificados VientoSur",
            quantity:1,
            unit_price:PRECIO_VIDEO,
            currency_id:"CLP"
          }],
          external_reference:referencia,
          notification_url:"https://buses-vientosur.onrender.com/webhook",
          back_urls:{
            success:"https://busesvientosur.cl/clasificados/vendedor/panel.html?video_pago=exito",
            failure:"https://busesvientosur.cl/clasificados/vendedor/panel.html?video_pago=error",
            pending:"https://busesvientosur.cl/clasificados/vendedor/panel.html?video_pago=pendiente"
          },
          auto_return:"approved"
        }
      });

      const {error:guardarError} = await supabaseAdmin
        .from("clasificados_videos")
        .update({
          preferencia_url:respuesta.init_point,
          updated_at:new Date().toISOString()
        })
        .eq("id",videoId)
        .eq("vendedor_id",sesion.user.id)
        .eq("estado","pendiente");

      if(guardarError) return errorServidor(res,guardarError);

      return res.json({ok:true,init_point:respuesta.init_point});
    } catch(error) {
      console.error("PAGO VIDEO CLASIFICADOS:",error);
      return res.status(500).json({ok:false,mensaje:"No se pudo iniciar el pago del video."});
    }
  });

  router.get("/videos/estado/:publicacionId", async (req,res) => {
    try {
      const sesion = await autenticarVendedor(req,res);
      if (!sesion) return;

      const publicacionId = String(req.params.publicacionId || "").trim();

      const {data:aviso,error:errorAviso} = await supabaseAdmin
        .from("clasificados_publicaciones")
        .select("id")
        .eq("id",publicacionId)
        .eq("vendedor_id",sesion.user.id)
        .maybeSingle();

      if (errorAviso) return errorServidor(res,errorAviso);
      if (!aviso) return res.status(404).json({ok:false,mensaje:"Publicación no encontrada."});

      const {data,error} = await supabaseAdmin
        .from("clasificados_videos")
        .select("id,estado,video_url")
        .eq("publicacion_id",publicacionId)
        .eq("vendedor_id",sesion.user.id)
        .maybeSingle();

      if(error) return errorServidor(res,error);
      return res.json({ok:true,video:data || null});
    } catch(error) {
      return errorServidor(res,error);
    }
  });


  const recibirVideo = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024 }
  });

  function ejecutarVideo(programa, argumentos) {
    return new Promise((resolve, reject) => {
      const proceso = spawn(programa, argumentos);
      let error = "";
      proceso.stderr.on("data", dato => error += dato.toString());
      proceso.on("error", reject);
      proceso.on("close", codigo => {
        if (codigo === 0) resolve();
        else reject(new Error(error.slice(-1200) || "Error convirtiendo video."));
      });
    });
  }

  router.post("/videos/procesar", async (req, res, next) => {
    try {
      const sesion = await autenticarVendedor(req, res);
      if (!sesion) return;
      req.sesionVideo = sesion;
      next();
    } catch (error) {
      return errorServidor(res, error);
    }
  }, recibirVideo.single("video"), async (req, res) => {
    let carpeta;
    try {
      const sesion = req.sesionVideo;
      if (!supabaseAdmin) {
        return res.status(500).json({ok:false,mensaje:"Almacenamiento no configurado."});
      }

      if (!req.file) {
        return res.status(400).json({ok:false,mensaje:"Selecciona un video."});
      }

      const extension = path.extname(req.file.originalname || "").toLowerCase();
      const mime = String(req.file.mimetype || "").toLowerCase();

      if (![".mp4",".mov",".m4v"].includes(extension) &&
          !["video/mp4","video/quicktime","video/x-m4v"].includes(mime)) {
        return res.status(400).json({ok:false,mensaje:"Formato no compatible. Usa MOV o MP4."});
      }

      const publicacionId = String(req.body.publicacion_id || "").trim();

      const {data:video,error} = await supabaseAdmin
        .from("clasificados_videos")
        .select("id,estado,vendedor_id,publicacion_id")
        .eq("publicacion_id",publicacionId)
        .eq("vendedor_id",sesion.user.id)
        .maybeSingle();

      if (error) return errorServidor(res,error);

      if (!video || video.estado !== "pagado") {
        return res.status(403).json({ok:false,mensaje:"El pago de $1 no está confirmado."});
      }

      carpeta = await fs.promises.mkdtemp(path.join(os.tmpdir(),"clasificados-"));
      const entrada = path.join(carpeta,"original");
      const salida = path.join(carpeta,"video.mp4");

      await fs.promises.writeFile(entrada,req.file.buffer);

      let duracionTexto = "";
      await new Promise((resolve,reject) => {
        const proceso = spawn(ffprobePath,[
          "-v","error","-show_entries","format=duration",
          "-of","default=noprint_wrappers=1:nokey=1",entrada
        ]);
        proceso.stdout.on("data",dato => duracionTexto += dato.toString());
        proceso.on("error",reject);
        proceso.on("close",codigo => codigo === 0 ? resolve() : reject(new Error("No se pudo leer el video.")));
      });

      const duracion = Number(duracionTexto.trim());

      if (!Number.isFinite(duracion) || duracion <= 0) {
        return res.status(400).json({ok:false,mensaje:"El video debe durar máximo 15 segundos."});
      }

      await ejecutarVideo(ffmpegPath,[
        "-y","-i",entrada,"-t","15",
        "-vf","scale=1280:1280:force_original_aspect_ratio=decrease",
        "-c:v","libx264","-preset","veryfast","-crf","28",
        "-pix_fmt","yuv420p","-c:a","aac","-b:a","64k",
        "-movflags","+faststart",salida
      ]);

      const convertido = await fs.promises.readFile(salida);

      if (!convertido.length || convertido.length > 5 * 1024 * 1024) {
        return res.status(400).json({ok:false,mensaje:"El video convertido supera los 5 MB."});
      }

      const ruta = sesion.user.id + "/" + publicacionId + "/" + video.id + ".mp4";

      const {error:subidaError} = await supabaseAdmin.storage
        .from(BUCKET_VIDEOS)
        .upload(ruta,convertido,{
          contentType:"video/mp4",
          upsert:true
        });

      if (subidaError) return errorServidor(res,subidaError);

      const {data:urlData} = supabaseAdmin.storage
        .from(BUCKET_VIDEOS)
        .getPublicUrl(ruta);

      const {data:actualizado,error:updateError} = await supabaseAdmin
        .from("clasificados_videos")
        .update({
          estado:"publicado",
          video_url:urlData.publicUrl,
          storage_path:ruta,
          duracion_segundos:Math.min(duracion,15),
          updated_at:new Date().toISOString()
        })
        .eq("id",video.id)
        .eq("estado","pagado")
        .select("id");

      if (updateError || !actualizado || !actualizado.length) {
        await supabaseAdmin.storage.from(BUCKET_VIDEOS).remove([ruta]);
        if (updateError) return errorServidor(res,updateError);
        return res.status(409).json({ok:false,mensaje:"No se pudo confirmar la publicación del video."});
      }

      return res.json({ok:true,mensaje:"Video convertido y publicado."});
    } catch (error) {
      console.error("VIDEO CLASIFICADOS:",error);
      return res.status(500).json({ok:false,mensaje:"No se pudo procesar el video."});
    } finally {
      if (carpeta) await fs.promises.rm(carpeta,{recursive:true,force:true}).catch(()=>{});
    }
  });



router.post("/planes/preferencia", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const precios = {
      plata: 7990,
      oro: 12990,
      platino: 19990
    };

    const plan = String(req.body?.plan || "").toLowerCase();
    const publicacionId = String(req.body?.publicacion_id || "").trim();

    if (!precios[plan] || !publicacionId) {
      return res.status(400).json({
        ok: false,
        mensaje: "Selecciona un plan y una publicación válidos."
      });
    }

    const { data: publicacion, error: publicacionError } = await sesion.auth
      .from("clasificados_publicaciones")
      .select("id,titulo")
      .eq("id", publicacionId)
      .eq("vendedor_id", sesion.user.id)
      .maybeSingle();

    if (publicacionError) return errorServidor(res, publicacionError);
    if (!publicacion) {
      return res.status(404).json({
        ok: false,
        mensaje: "La publicación no existe o no pertenece a tu cuenta."
      });
    }

    const referencia = JSON.stringify({
      tipo_pago: "clasificados",
      vendedor_id: sesion.user.id,
      publicacion_id: publicacion.id,
      plan,
      monto: precios[plan]
    });

    const preferenceClient = new Preference(mpClient);
    const respuesta = await preferenceClient.create({
      body: {
        items: [{
          title: "Plan " + plan.charAt(0).toUpperCase() + plan.slice(1) + " - Clasificados VientoSur",
          quantity: 1,
          unit_price: precios[plan],
          currency_id: "CLP"
        }],
        external_reference: referencia,
        notification_url: "https://buses-vientosur.onrender.com/webhook",
        back_urls: {
          success: "https://buses-vientosur.cl/clasificados/planes.html?estado=exito",
          failure: "https://buses-vientosur.cl/clasificados/planes.html?estado=error",
          pending: "https://buses-vientosur.cl/clasificados/planes.html?estado=pendiente"
        },
        auto_return: "approved"
      }
    });

    return res.json({
      ok: true,
      init_point: respuesta.init_point
    });
  } catch (error) {
    console.error("ERROR CREANDO PAGO CLASIFICADOS:", error);
    return res.status(500).json({
      ok: false,
      mensaje: "No se pudo iniciar el pago. Intenta nuevamente."
    });
  }
});

router.get("/mis-publicaciones", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const { data, error } = await sesion.auth
      .from("clasificados_publicaciones")
      .select('id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,categoria_id,created_at,tipo_vehiculo,marca,modelo,"año",kilometraje,cilindrada_cc,color,puertas,dormitorios,banos,metros_cuadrados,capacidad_personas,fecha_vencimiento,renovaciones')
      .eq("vendedor_id", sesion.user.id)
      .order("created_at", { ascending: false });

    if (error) return errorServidor(res, error);

    const publicaciones = data || [];
    const ids = publicaciones.map(p => p.id);
    let promociones = [];

    if (ids.length) {
      const { data: registros, error: errorPromociones } = await supabase
        .from("clasificados_promociones")
        .select("publicacion_id,plan,fecha_fin,estado")
        .eq("vendedor_id", sesion.user.id)
        .in("publicacion_id", ids)
        .in("estado", ["activa", "vencida"])
        .order("fecha_fin", { ascending: false });

      if (errorPromociones) return errorServidor(res, errorPromociones);
      promociones = registros || [];
    }

    const prioridad = { plata: 1, oro: 2, platino: 3 };
    const mejorPlan = new Map();
    const ahora = Date.now();

    for (const registro of promociones) {
      const promo = {
        ...registro,
        estado: registro.estado === "activa" &&
          (!registro.fecha_fin || new Date(registro.fecha_fin).getTime() <= ahora)
            ? "vencida"
            : registro.estado
      };

      const actual = mejorPlan.get(promo.publicacion_id);

      if (!actual) {
        mejorPlan.set(promo.publicacion_id, promo);
        continue;
      }

      if (promo.estado === "activa" && actual.estado !== "activa") {
        mejorPlan.set(promo.publicacion_id, promo);
        continue;
      }

      if (
        promo.estado === "activa" &&
        actual.estado === "activa" &&
        prioridad[promo.plan] > prioridad[actual.plan]
      ) {
        mejorPlan.set(promo.publicacion_id, promo);
      }
    }

    let videos = [];
    if (ids.length) {
      const {data,error:errorVideos} = await sesion.auth
        .from("clasificados_videos")
        .select("publicacion_id,estado,video_url")
        .eq("vendedor_id",sesion.user.id)
        .in("publicacion_id",ids);
      if (errorVideos) return errorServidor(res,errorVideos);
      videos = data || [];
    }
    const mapaVideos = new Map(videos.map(v => [v.publicacion_id,v]));

    const resultado = publicaciones.map(p => {
      const promo = mejorPlan.get(p.id);

      return {
        ...p,
        plan_destacado: promo?.estado === "activa" ? promo.plan : null,
        promocion_hasta: promo?.fecha_fin || null,
        promocion_estado: promo?.estado || null,
        ultimo_plan: promo?.plan || null,
        video_estado: mapaVideos.get(p.id)?.estado || null,
        video_url: mapaVideos.get(p.id)?.video_url || null
      };
    });

    res.json({ ok: true, publicaciones: resultado });
  } catch (error) {
    return errorServidor(res, error);
  }
});


router.post("/publicaciones/:id/renovar", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const { data: aviso, error: consultaError } = await sesion.auth
      .from("clasificados_publicaciones")
      .select("id,fecha_vencimiento,renovaciones")
      .eq("id", req.params.id)
      .eq("vendedor_id", sesion.user.id)
      .maybeSingle();

    if (consultaError) return errorServidor(res, consultaError);
    if (!aviso) {
      return res.status(404).json({
        ok: false,
        mensaje: "Aviso no encontrado."
      });
    }

    const ahora = Date.now();
    const vencimientoActual = aviso.fecha_vencimiento
      ? new Date(aviso.fecha_vencimiento).getTime()
      : ahora;

    const base = Math.max(
      ahora,
      Number.isFinite(vencimientoActual) ? vencimientoActual : ahora
    );

    const nuevaFecha = new Date(
      base + 30 * 24 * 60 * 60 * 1000
    ).toISOString();

    const { data, error } = await sesion.auth
      .from("clasificados_publicaciones")
      .update({
        fecha_vencimiento: nuevaFecha,
        renovaciones: (Number(aviso.renovaciones) || 0) + 1
      })
      .eq("id", aviso.id)
      .eq("vendedor_id", sesion.user.id)
      .select("id,fecha_vencimiento,renovaciones")
      .single();

    if (error) return errorServidor(res, error);

    res.json({
      ok: true,
      mensaje: "Aviso renovado por 30 días.",
      publicacion: data
    });
  } catch (error) {
    return errorServidor(res, error);
  }
});

router.post("/publicaciones", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const {
      titulo, descripcion, precio, comuna, categoria_id,
      condicion = "usado",
      tipo_vehiculo, marca, modelo, año, kilometraje,
      cilindrada_cc, color, puertas, dormitorios, banos,
      metros_cuadrados, capacidad_personas
    } = req.body || {};
    const valor = Number(precio);

    if (
      typeof titulo !== "string" || titulo.trim().length < 5 || titulo.trim().length > 120 ||
      typeof descripcion !== "string" || descripcion.trim().length < 10 || descripcion.trim().length > 5000 ||
      !Number.isFinite(valor) || valor < 0 ||
      typeof comuna !== "string" || comuna.trim().length < 2 || comuna.trim().length > 100 ||
      !["nuevo", "usado"].includes(condicion)
    ) {
      return res.status(400).json({ ok: false, mensaje: "Revisa el título, descripción, precio y comuna." });
    }

    const nuevo = {
      vendedor_id: sesion.user.id,
      titulo: titulo.trim(),
      descripcion: descripcion.trim(),
      precio: valor,
      comuna: comuna.trim(),
      condicion,
      categoria_id: categoria_id || null,
      tipo_vehiculo: tipo_vehiculo || null,
      marca: marca || null,
      modelo: modelo || null,
      "año": año ? Number(año) : null,
      kilometraje: kilometraje !== "" && kilometraje != null ? Number(kilometraje) : null,
      cilindrada_cc: cilindrada_cc !== "" && cilindrada_cc != null ? Number(cilindrada_cc) : null,
      color: color || null,
      puertas: puertas !== "" && puertas != null ? Number(puertas) : null,
      dormitorios: dormitorios !== "" && dormitorios != null ? Number(dormitorios) : null,
      banos: banos !== "" && banos != null ? Number(banos) : null,
      metros_cuadrados: metros_cuadrados !== "" && metros_cuadrados != null ? Number(metros_cuadrados) : null,
      capacidad_personas: capacidad_personas !== "" && capacidad_personas != null ? Number(capacidad_personas) : null,
      estado: "publicado",
      destacada: false,
      fecha_vencimiento: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      renovaciones: 0
    };

    const { data, error } = await sesion.auth
      .from("clasificados_publicaciones")
      .insert(nuevo)
      .select("id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,categoria_id,created_at")
      .single();

    if (error) return errorServidor(res, error);
    res.status(201).json({ ok: true, publicacion: data });
  } catch (error) {
    return errorServidor(res, error);
  }
});


router.post("/publicaciones/:id/fotos", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const urls = req.body?.urls;
    if (!Array.isArray(urls) || urls.length < 1 || urls.length > 5) {
      return res.status(400).json({
        ok: false,
        mensaje: "Debes enviar entre 1 y 5 fotografías."
      });
    }

    const { data: aviso, error: avisoError } = await sesion.auth
      .from("clasificados_publicaciones")
      .select("id,foto_url")
      .eq("id", req.params.id)
      .eq("vendedor_id", sesion.user.id)
      .maybeSingle();

    if (avisoError) return errorServidor(res, avisoError);
    if (!aviso) {
      return res.status(404).json({
        ok: false,
        mensaje: "Aviso no encontrado."
      });
    }

    const prefijo = "/storage/v1/object/public/clasificados-fotos/" + sesion.user.id + "/" + aviso.id + "/";
    const validas = urls.every(url =>
      typeof url === "string" &&
      url.length <= 2000 &&
      url.includes(prefijo)
    );

    if (!validas) {
      return res.status(400).json({
        ok: false,
        mensaje: "Una o más direcciones de fotografía no son válidas."
      });
    }

    const { data: existentes, error: consultaError } = await sesion.auth
      .from("clasificados_fotos")
      .select("id")
      .eq("publicacion_id", aviso.id);

    if (consultaError) return errorServidor(res, consultaError);

    if (existentes.length + urls.length > 5) {
      return res.status(400).json({
        ok: false,
        mensaje: "Este aviso admite un máximo de 5 fotografías."
      });
    }

    const filas = urls.map((foto_url, i) => ({
      publicacion_id: aviso.id,
      foto_url,
      orden: existentes.length + i + 1
    }));

    const { data, error } = await sesion.auth
      .from("clasificados_fotos")
      .insert(filas)
      .select("id,publicacion_id,foto_url,orden");

    if (error) return errorServidor(res, error);

    if (!aviso.foto_url && data.length) {
      await sesion.auth
        .from("clasificados_publicaciones")
        .update({ foto_url: data[0].foto_url })
        .eq("id", aviso.id)
        .eq("vendedor_id", sesion.user.id);
    }

    res.status(201).json({ ok: true, fotos: data });
  } catch (error) {
    return errorServidor(res, error);
  }
});

router.patch("/publicaciones/:id", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const permitidos = [
      "titulo", "descripcion", "precio", "comuna", "categoria_id", "condicion",
      "tipo_vehiculo", "marca", "modelo", "año", "kilometraje",
      "cilindrada_cc", "color", "puertas", "dormitorios", "banos",
      "metros_cuadrados", "capacidad_personas"
    ];
    const cambios = {};
    for (const campo of permitidos) {
      if (req.body && Object.prototype.hasOwnProperty.call(req.body, campo)) {
        cambios[campo] = req.body[campo];
      }
    }

    if (!Object.keys(cambios).length) {
      return res.status(400).json({ ok: false, mensaje: "No hay cambios para guardar." });
    }
    if (cambios.titulo !== undefined &&
        (typeof cambios.titulo !== "string" || cambios.titulo.trim().length < 5 || cambios.titulo.trim().length > 120)) {
      return res.status(400).json({ ok: false, mensaje: "Título inválido." });
    }
    if (cambios.descripcion !== undefined &&
        (typeof cambios.descripcion !== "string" || cambios.descripcion.trim().length < 10 || cambios.descripcion.trim().length > 5000)) {
      return res.status(400).json({ ok: false, mensaje: "Descripción inválida." });
    }
    if (cambios.precio !== undefined &&
        (!Number.isFinite(Number(cambios.precio)) || Number(cambios.precio) < 0)) {
      return res.status(400).json({ ok: false, mensaje: "Precio inválido." });
    }
    if (cambios.comuna !== undefined &&
        (typeof cambios.comuna !== "string" || cambios.comuna.trim().length < 2 || cambios.comuna.trim().length > 100)) {
      return res.status(400).json({ ok: false, mensaje: "Comuna inválida." });
    }
    if (cambios.condicion !== undefined &&
        !["nuevo", "usado"].includes(cambios.condicion)) {
      return res.status(400).json({ ok: false, mensaje: "Estado del producto inválido." });
    }

    if (cambios.titulo) cambios.titulo = cambios.titulo.trim();
    if (cambios.descripcion) cambios.descripcion = cambios.descripcion.trim();
    if (cambios.comuna) cambios.comuna = cambios.comuna.trim();
    if (cambios.precio !== undefined) cambios.precio = Number(cambios.precio);

    const camposNumericos = [
      "año", "kilometraje", "cilindrada_cc", "puertas",
      "dormitorios", "banos", "metros_cuadrados", "capacidad_personas"
    ];

    for (const campo of camposNumericos) {
      if (cambios[campo] !== undefined) {
        cambios[campo] = cambios[campo] === "" || cambios[campo] === null
          ? null
          : Number(cambios[campo]);

        if (cambios[campo] !== null &&
            (!Number.isFinite(cambios[campo]) || cambios[campo] < 0)) {
          return res.status(400).json({ ok: false, mensaje: "Valor inválido en " + campo });
        }
      }
    }

    const { data, error } = await sesion.auth
      .from("clasificados_publicaciones")
      .update(cambios)
      .eq("id", req.params.id)
      .eq("vendedor_id", sesion.user.id)
      .select('id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,categoria_id,created_at,tipo_vehiculo,marca,modelo,"año",kilometraje,cilindrada_cc,color,puertas,dormitorios,banos,metros_cuadrados,capacidad_personas,fecha_vencimiento,renovaciones')
      .maybeSingle();

    if (error) return errorServidor(res, error);
    if (!data) return res.status(404).json({ ok: false, mensaje: "Aviso no encontrado." });
    res.json({ ok: true, publicacion: data });
  } catch (error) {
    return errorServidor(res, error);
  }
});

router.delete("/publicaciones/:id", async (req, res) => {
  try {
    const sesion = await autenticarVendedor(req, res);
    if (!sesion) return;

    const { data, error } = await sesion.auth
      .from("clasificados_publicaciones")
      .delete()
      .eq("id", req.params.id)
      .eq("vendedor_id", sesion.user.id)
      .select("id")
      .maybeSingle();

    if (error) return errorServidor(res, error);
    if (!data) return res.status(404).json({ ok: false, mensaje: "Aviso no encontrado." });
    res.json({ ok: true, mensaje: "Publicación eliminada." });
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
      const comuna = String(req.query.comuna || "").trim().slice(0, 80);
      const vendedorId = String(req.query.vendedor_id || "").trim();
      const limite = Math.min(Math.max(Number(req.query.limite) || 24, 1), 50);

      let consulta = supabase
        .from("clasificados_publicaciones")
        .select("id,titulo,descripcion,precio,comuna,foto_url,estado,destacada,created_at,categoria_id,fecha_vencimiento,renovaciones")
        .eq("estado", "publicado")
        .order("created_at", { ascending: false });

      if (busqueda) {
        const termino = busqueda.replace(/[%_]/g, "");
        consulta = consulta.or("titulo.ilike.%"+termino+"%,descripcion.ilike.%"+termino+"%");
      }
      if (categoria) consulta = consulta.eq("categoria_id", categoria);
      if (comuna) consulta = consulta.ilike("comuna", "%" + comuna + "%");
      if (vendedorId) consulta = consulta.eq("vendedor_id", vendedorId);

      const { data, error } = await consulta;
      if (error) return errorServidor(res, error);

      const ids = (data || []).map(p => p.id);
      let promociones = [];

      if (ids.length) {
        const { data: activas, error: errorPromociones } = await supabase
          .from("clasificados_promociones")
          .select("publicacion_id,plan,fecha_fin")
          .in("publicacion_id", ids)
          .eq("estado", "activa")
          .gt("fecha_fin", new Date().toISOString());

        if (errorPromociones) return errorServidor(res, errorPromociones);
        promociones = activas || [];
      }

      const prioridad = { platino: 3, oro: 2, plata: 1 };
      const mejorPlan = new Map();

      for (const promo of promociones) {
        const actual = mejorPlan.get(promo.publicacion_id);
        if (!actual || (prioridad[promo.plan] || 0) > (prioridad[actual.plan] || 0)) {
          mejorPlan.set(promo.publicacion_id, promo);
        }
      }

      const ordenadas = (data || []).map(p => ({
        ...p,
        plan_destacado: mejorPlan.get(p.id)?.plan || null,
        destacada: mejorPlan.has(p.id)
      })).sort((a, b) => {
        const diferencia = (prioridad[b.plan_destacado] || 0) - (prioridad[a.plan_destacado] || 0);
        if (diferencia) return diferencia;
        return new Date(b.created_at) - new Date(a.created_at);
      }).slice(0, limite);

      res.json({ ok: true, publicaciones: ordenadas });
    } catch (error) {
      return errorServidor(res, error);
    }
  });

  router.get("/publicaciones/:id", async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("clasificados_publicaciones")
        .select('id,vendedor_id,titulo,descripcion,precio,comuna,condicion,foto_url,estado,destacada,created_at,categoria_id,tipo_vehiculo,marca,modelo,"año",kilometraje,cilindrada_cc,color,puertas,dormitorios,banos,metros_cuadrados,capacidad_personas,fecha_vencimiento,renovaciones')
        .eq("id", req.params.id)
        .eq("estado", "publicado")
        .maybeSingle();

      if (error) return errorServidor(res, error);

      if (!data) {
        return res.status(404).json({
          ok: false,
          mensaje: "Publicación no encontrada."
        });
      }

      const { data: vendedor, error: vendedorError } = await supabase
        .from("clasificados_vendedores")
        .select("nombre,telefono")
        .eq("id", data.vendedor_id)
        .maybeSingle();

      if (vendedorError) return errorServidor(res, vendedorError);

      const { data: fotos, error: fotosError } = await supabase
        .from("clasificados_fotos")
        .select("id,foto_url,orden")
        .eq("publicacion_id", data.id)
        .order("orden", { ascending: true });

      if (fotosError) return errorServidor(res, fotosError);

      const {data:video,error:errorVideo} = await supabaseAdmin
        .from("clasificados_videos")
        .select("video_url,duracion_segundos")
        .eq("publicacion_id",data.id)
        .eq("estado","publicado")
        .maybeSingle();

      if(errorVideo) return errorServidor(res,errorVideo);
      const publicacion = {...data, video_url:video?.video_url || null,
        video_duracion_segundos:video?.duracion_segundos || null};

      res.json({
        ok: true,
        publicacion: {
          ...publicacion,
          fotos: fotos || [],
          vendedor: vendedor ? {
            nombre: vendedor.nombre,
            telefono: vendedor.telefono
          } : null
        }
      });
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
