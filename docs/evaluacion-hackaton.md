# Evaluación en Platanus Hack 26

> Este documento no es la rúbrica oficial —esa está en [`evaluation-rubric.md`](./evaluation-rubric.md)—:
> es la lectura del equipo sobre cómo nos fue, con los números completos a la vista. Incluye lo que
> nos gustó y lo que no.

![Resultados de la evaluación general: 45.5/100, promedio de equipos 52.9](./resultados-evaluacion.svg)

*Réplica vectorial de la tarjeta original; los puntajes son los publicados por la organización.*

## Ficha

| | |
|---|---|
| Evento | Platanus Hack 26 · Santiago |
| Track | Simulaciones |
| Equipo | team-22 (5 personas) |
| Duración | 36 horas |
| Fuente | Tarjeta de resultados de la organización (captura del equipo) |
| Resultado | **45.5/100** ponderado · promedio de equipos **52.9** |
| Mejor criterio | Ejecución **69.8** · **#11 de 48** · top 23 % |

## Los números, sin maquillaje

| Criterio | Peso | root | Promedio | Diferencia | Aporte al 45.5 |
|---|---:|---:|---:|---:|---:|
| Originalidad | 15 % | 20.4 | 48.8 | **−28.4** | 3.1 |
| Ambición | 20 % | 39.6 | 51.5 | −11.9 | 7.9 |
| Ejecución | 20 % | **69.8** | 55.2 | **+14.6** | 14.0 |
| Aspecto técnico | 25 % | 50.5 | 59.4 | −8.9 | 12.6 |
| Impacto | 20 % | 39.6 | 46.8 | −7.2 | 7.9 |
| **Total** | **100 %** | **45.5** | **52.9** | **−7.4** | **45.5** |

El puntaje final es ponderado, no un promedio simple. Originalidad pesa 15 %; aspecto técnico, 25 %.
Aun así, la brecha de originalidad es la que más nos costó: **−28.4 puntos** contra el promedio.
La ejecución es el único criterio donde quedamos arriba, y por un margen claro: **+14.6**. Los
puntajes están normalizados por juez, de 0 a 100.

Visto en conjunto: ejecución arriba; originalidad, ambición e impacto por debajo, con ambición e
impacto empatados en 39.6. El proyecto se percibió como amplio y bien construido, pero no como una
idea nueva, y su valor quedó lejos del beneficio inmediato que premia la evaluación.

## Nuestra lectura, criterio por criterio

### Originalidad (20.4 vs 48.8): Chile juega en otra liga

Llegamos convencidos de que «simular hacia dónde va una comuna según si los planes se cumplen» era
una idea distinta. La evaluación no lo vio así. **Nuestra impresión es que el ecosistema técnico
chileno está mucho más avanzado de lo que esperábamos**: el listón lo fijan equipos que llevan años
construyendo simulación, civic tech, modelos climáticos y agentes, y acá se compararon 48 proyectos
de todos los escenarios. Frente a ese listón, nuestra idea se leyó como una variante más.

Lo que sí era distinto quedó enterrado en el repositorio: el historial real de cumplimiento del
PPDA (24 % conforme, 55 % sin evidencia), las bandas de 500 réplicas, la validación fuera de
muestra. Eso no se ve en una demo de tres minutos; se ve leyendo. **La originalidad se pierde
cuando el diferenciador es metodológico y la vitrina es visual.**

### Ambición (39.6 vs 51.5): confundimos alcance con ambición

Construimos seis dominios, 52 comunas, diez años, 500 réplicas y cinco fuentes de datos. En el
papel es ambicioso. Pero la rúbrica mide «qué tan alto apuntaron para 36 horas» según lo que la
demo deja ver, y una demo que muestra un mapa con capas se lee como *ancha*, no como *profunda*.
Nuestra hipótesis es que los equipos que quedaron arriba mostraron **una sola cosa difícil
funcionando de punta a punta**. La lección: la ambición se demuestra resolviendo un problema duro,
no enumerando módulos.

### Ejecución (69.8 vs 55.2 · #11 de 48): acá sí, y con orgullo

Es el criterio que mide si el producto funciona y si los flujos son coherentes. Quedamos en el
**top 23 % (puesto 11 de 48)**. El sitio se desplegó, la simulación corre con una semilla y se
reproduce, la validación se regenera con un comando y ningún número de la interfaz se inventa.
También hubo aristas: la interfaz es solo de escritorio y la demo dependía de un guion aceitado.
No es un 90, pero es el tipo de resultado que un ingeniero puede defender con evidencia.

### Aspecto técnico (50.5 vs 59.4): la IA que decidimos no usar

El núcleo no usa un modelo de lenguaje a propósito: 500 réplicas de Monte Carlo, calibradas con
censo, calidad del aire, delitos y licitaciones, y validadas contra años que el modelo no vio. La
IA cumple un papel acotado: traduce el caso que escribe la persona a un catálogo cerrado de
perfiles y pesos. Usamos Claude Sonnet con salida estructurada, validación en el servidor y
**29 de 29** casos correctos, incluida una inyección de prompt.

En un hackatón de IA de 2026, esa proporción se lee como «menos IA», aunque sea más ingeniería.
La rúbrica no mide si los números son correctos: mide si el trabajo técnico **se siente** real y
no trivial. Defendemos la decisión —los números no pueden salir de un modelo de lenguaje—, pero
la comunicamos mal: mostramos la IA como un detalle de infraestructura y no como una decisión de
ingeniería con criterio. **No es que no usáramos IA; es que no la pusimos en el centro del relato.**

### Impacto (39.6 vs 46.8): el usuario correcto no es el usuario visible

Nuestros dos usuarios son un equipo municipal que quiere ensayar un plan antes de aprobarlo y una
persona que compra vivienda a diez años. Son reales, pero su dolor es de largo plazo. La evaluación
premia el valor inmediato y visible. Pudimos mostrar a una familia concreta con un hijo asmático
eligiendo comuna, con un antes y un después; mostramos seis dominios y un mapa. El impacto estaba
ahí, pero diluido.

## Lo que no vamos a decir

- **«Nos robaron».** No. La rúbrica y los pesos eran públicos, nos compararon con 48 equipos bajo
  el mismo criterio y el 45.5 es consistente con lo que mostramos. Duele, pero es un resultado,
  no una injusticia.
- **«El jurado no entendió».** La comunicación es parte del producto. Si el diferenciador no se
  vio, también es nuestra responsabilidad.
- **«El modelo es perfecto».** No: la población pierde contra «sin cambio», la seguridad empata a
  un año y el aire acierta la magnitud regional pero no qué comunas mejoran más. Eso está publicado
  en [`validacion.md`](./validacion.md).
- **«No usamos IA».** Falso. La usamos donde agrega valor y la acotamos donde no. Decir lo
  contrario sería esconder la decisión de ingeniería más interesante del proyecto.

## Qué haríamos distinto en las próximas 36 horas

| Mantendríamos | Cambiaríamos |
|---|---|
| Núcleo reproducible por semilla (Monte Carlo) | Un dominio profundo y visible en vez de seis dominios |
| Bandas p10–p90, nunca un número solo | Una capa de IA que aporte de verdad (agente que corre escenarios y explica supuestos con citas), no IA decorativa |
| Validación fuera de muestra publicada | La validación en pantalla, no solo en el README |
| LLM acotado a interpretar el caso | Un caso de usuario con nombre, decisión y número |
| 329 pruebas y ADRs | Ensayar el pitch cinco veces con cronómetro |

## Lo que sí aguantó

- **329 pruebas** del núcleo y de los datos.
- `make validate` recalibra y reproduce la tabla de validación completa.
- **29 de 29** frases de prueba resueltas como se esperaba, incluida una inyección de prompt.
- Simulación reproducible por semilla y sitio desplegado.
- Decisiones y límites documentados en [`decisiones-tecnicas.md`](./decisiones-tecnicas.md) y en
  los [ADRs](./adr/).

## Cierre

Un 45.5 no es el resultado que queríamos. Pero preferimos un 45.5 defendible a un 70 inflado.
La ejecución quedó en el **top 23 % (puesto 11 de 48)**, y eso es lo que un ingeniero puede
mostrar: el producto funcionó, los números se reproducen y los límites están escritos. El
siguiente paso no es maquillar la nota; es contar mejor lo que ya construimos.

Como equipo, nos quedamos con la parte que sí depende de nosotros: **entregamos una implementación
limpia y una ejecución de la que estamos orgullosos**.
