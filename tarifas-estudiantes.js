const tarifasEstudiantes = {
  Temuco_Parada6: 600,
  Temuco_Lolen: 600,
  Temuco_Arauco: 700,
  Temuco_LasDichas: 700,
  Temuco_Limite: 800,
  Temuco_BarrosArana: 1700,
  Temuco_Parada31: 1800,
  Temuco_TeodoroSchmidt: 1900,
  Temuco_Hualpin: 2000,
  Temuco_Tolten: 2000
};

function normalizarLugar(valor) {
  return String(valor || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();
}

function obtenerTarifaEstudiante(origen, destino) {
  const a = normalizarLugar(origen);
  const b = normalizarLugar(destino);

  for (const [ruta, precio] of Object.entries(tarifasEstudiantes)) {
    const [inicio, fin] = ruta.split("_");

    const x = normalizarLugar(inicio);
    const y = normalizarLugar(fin);

    if (
      (a === x && b === y) ||
      (a === y && b === x)
    ) {
      return precio;
    }
  }

  return null;
}

module.exports = { obtenerTarifaEstudiante };
