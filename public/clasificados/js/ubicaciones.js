(function(){
  let comunas = [];

  async function cargar(){
    if(comunas.length) return comunas;
    const r = await fetch("/clasificados/js/comunas-chile.json");
    if(!r.ok) throw new Error("No se pudo cargar el listado de comunas.");
    comunas = await r.json();
    return comunas;
  }

  function iniciar(regionId, comunaId, valorComuna=""){
    const region = document.getElementById(regionId);
    const comuna = document.getElementById(comunaId);

    function cargarComunas(){
      const seleccion = comunas.filter(x => x.nombre_region === region.value);
      comuna.innerHTML = '<option value="">Selecciona una comuna</option>';
      seleccion.forEach(x => {
        const op = document.createElement("option");
        op.value = x.nombre_comuna;
        op.textContent = x.nombre_comuna;
        comuna.appendChild(op);
      });
      comuna.disabled = !region.value;
    }

    const regiones = [...new Set(comunas.map(x => x.nombre_region))];
    region.innerHTML = '<option value="">Selecciona una región</option>';
    regiones.forEach(nombre => {
      const op = document.createElement("option");
      op.value = nombre;
      op.textContent = nombre;
      region.appendChild(op);
    });

    if(valorComuna){
      const encontrada = comunas.find(x => x.nombre_comuna.toLowerCase() === valorComuna.toLowerCase());
      if(encontrada){
        region.value = encontrada.nombre_region;
        cargarComunas();
        comuna.value = encontrada.nombre_comuna;
      }
    }

    region.addEventListener("change", cargarComunas);
    comuna.disabled = !region.value;
  }

  window.SelectorUbicacion = { cargar, iniciar };
})();
