-- Dr. Bike - la base pasa de Curl Curl a Bondi Junction (Diego, 7-dic-2026:
-- "pon que la base es esta area ... dentro de ese cuadro, que salga $35 el
-- fee", el cuadro de Rose Bay a Bondi Junction).
--
-- callout_zones es el respaldo de api/_coverage.js cuando el mapa esta caido:
-- tiene que dar la misma escalera que el codigo, medida desde la base nueva.
-- Cada suburbio va en la fila de su franja segun los minutos reales medidos
-- el 7-dic-2026 desde Bondi Junction (mismo geocoder, mismo ruteador, mismo
-- factor de trafico que la reserva). Las filas de mas de $60 significan
-- "fuera de las 45 min": se cotiza, no se cobra.
--
-- Los nombres nuevos no nombran ninguna zona: el cliente ya no los ve (el
-- "Check my fee" dejo de mostrarlos), solo Diego en sus mensajes.
--
-- Solo UPDATE, nada se borra. Seguro de correr dos veces: cada fila se busca
-- por su nombre viejo, asi que la segunda vez no encuentra nada y no cambia
-- nada. ORDEN: correr ESTE SQL y mergear el PR enseguida despues.

update public.callout_zones
   set name = 'Banda $35 (hasta 20 min)', callout_fee = 35,
       suburbs = array['bondi junction', 'woollahra', 'bellevue hill', 'bondi', 'edgecliff', 'waverley', 'paddington', 'bondi beach', 'bronte', 'darling point', 'double bay', 'north bondi', 'tamarama', 'clovelly', 'darlinghurst', 'randwick', 'dover heights', 'point piper', 'rose bay', 'woolloomooloo', 'coogee', 'potts point', 'kensington', 'redfern', 'surry hills', 'sydney cbd', 'ultimo', 'waterloo', 'haymarket', 'kingsford', 'milsons point', 'zetland', 'chippendale', 'glebe', 'maroubra', 'pyrmont', 'vaucluse', 'north sydney', 'rozelle', 'watsons bay', 'alexandria', 'annandale', 'camperdown', 'rosebery', 'the rocks', 'balmain', 'cammeray', 'cremorne', 'kirribilli', 'leichhardt', 'lilyfield', 'malabar', 'naremburn', 'neutral bay', 'waverton', 'birchgrove', 'botany', 'crows nest', 'drummoyne', 'erskineville', 'mascot', 'newtown', 'st peters', 'willoughby']
 where name = 'Northern Beaches';

update public.callout_zones
   set name = 'Banda $45 (20 a 35 min)', callout_fee = 45,
       suburbs = array['enmore', 'haberfield', 'matraville', 'st leonards', 'stanmore', 'artarmon', 'lane cove', 'mosman', 'northbridge', 'petersham', 'sydenham', 'wollstonecraft', 'castlecrag', 'croydon', 'five dock', 'greenwich', 'hunters hill', 'little bay', 'gladesville', 'rockdale', 'ashfield', 'chatswood', 'dulwich hill', 'marrickville', 'roseville', 'tempe', 'burwood', 'clontarf', 'homebush', 'hurlstone park', 'kogarah', 'lindfield', 'seaforth', 'strathfield', 'balgowlah', 'bexley', 'carlton', 'fairlight', 'macquarie park', 'ryde', 'top ryde', 'forestville', 'eastwood', 'killara', 'manly', 'west ryde']
 where name = 'North Shore / Hornsby';

update public.callout_zones
   set name = 'Banda $60 (35 a 45 min)', callout_fee = 60,
       suburbs = array['brookvale', 'epping', 'gordon', 'granville', 'hurstville', 'meadowbank', 'auburn', 'frenchs forest', 'freshwater', 'killarney heights', 'pymble', 'queenscliff', 'allambie heights', 'beacon hill', 'belrose', 'harris park', 'rosehill', 'curl curl', 'dee why', 'narraweena', 'parramatta', 'bankstown', 'cromer', 'st ives', 'turramurra', 'westmead', 'caringbah', 'davidson', 'collaroy', 'miranda']
 where name = 'City & Inner Sydney';

update public.callout_zones
   set name = 'Fuera de zona (45 a 60 min)', callout_fee = 65,
       suburbs = array['wahroonga', 'baulkham hills', 'terrey hills', 'castle hill', 'gymea', 'narrabeen', 'cronulla', 'waitara', 'elanora heights', 'ingleside', 'bella vista', 'asquith', 'engadine', 'mona vale', 'kellyville', 'hornsby', 'warriewood', 'berowra', 'newport', 'rouse hill']
 where name = 'Western Sydney (cerca)';

update public.callout_zones
   set name = 'Fuera de zona (mas de 60 min)', callout_fee = 75,
       suburbs = array['mount colah', 'sutherland', 'st marys', 'avalon beach', 'jamisontown', 'glenmore park', 'kingswood', 'penrith', 'palm beach']
 where name = 'Western Sydney (lejos) / St George';

-- verificar: 5 filas, $35 / $45 / $60 / $65 / $75, y bondi junction en la de $35
select name, callout_fee, array_length(suburbs, 1) as suburbios
  from public.callout_zones order by callout_fee;
select name from public.callout_zones where 'bondi junction' = any(suburbs);
