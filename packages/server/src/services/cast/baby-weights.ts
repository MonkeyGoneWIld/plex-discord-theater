/**
 * What makes a head a baby's, in the numbers places.ts gives of it: a straight
 * line through them, learned from 1,111 faces under three years old and 2,577
 * older ones (FairFace by Karkkainen and Joo, CC BY 4.0), each as it is and as
 * a film might have it, darker, bluer or softer. Of the babies in pictures it
 * had not seen 66 in 100 are told from one alone, with one in a hundred others
 * taken for one; the bot asks many pictures of a face, and not one (same-head.ts).
 */
const LINE = Int8Array.from(Buffer.from("2P24rBHwCCUCCYHxavDbtB7xAPYO82LoZusT+vvVUuBYwRzcvMDvo3oAK+4M57gkijEsVMS5DyXzFxsHsRT5FBYX/dcJukAM8hodCx4IFRMq/tYa/fojQbjV9iAaKuvJHgsH/MABIvPwScQv8tjmKCHvzlYXE+D46O3m/94b1h8dHt3yDRkW/soLBO8JDcvXHVseMAb9CT/uEhAAoCHY5vcWL/LIwNfIIOLEPTsr4TRF/RX59fgVEBlW1xT0QNTR1Onh7gXMFgo95N0GAt0J8Gc49hUpw8EE1yTrSBwKNiLpHwri+A0mFtPiufEaKKgdP9jN/RkIwk1auv41Afm7ABX87/7lxjL5BvcMEe7x3iVdwZNGNZsJD9AaFCr//DcM8qvdIUIBFSjf9rZRFAr//urV6QH3TzbfUd3q4THxAQnswwe9UfkW5/DXAPD2EdkE4QreCuPvNDkuA+/m5f3W4EtLCMofDbtoF7xWARnlSiz/3yaMwBHs2J4VVAVPBCHPxu3DsxEVABgN3JgRbAAWtg7I6wQJ4Uz5S+b7EAzbINAg8A7greXKzXANGB0KFeYzkPrzJp7d6Cf3Hwn5yhDaFPTKMfo560MK1hsK60LpGgA2M/oGCAQ8Ma694QkgafkOVRQY9MX8EuP7R805E+P1MQDmxyUYHrgWDgwIDvgVyjkLHwzn6UIe+6QO9vkI9PbfEW0d4hERDUviBSL10Bz98O7fYf2iu+ejLsy8QAMZ3Fw/Bgvu3+MnEApb0/sNFBzs3MnUDB2/KgAp9MHyC+wZATg0wfwR5OIq8D/5Zh0xLwLKM/L25PUG9h4ExusHIMD4MM3OIg7n9wkyv9xC7+Co/QgrAP8U9ewfGfrJMODbBh40Bqs1Hcr45bDs/hz7GAIADp/wLC4PIBoa2OoRQCX9z+zo9jQJT1jUa9zi4i31vzMEHvHHMevuHPvkF9MGEwDxvO3YRN3NJj440TT48wPH7j0L/gIIE+IYFb9l/PEBVUIRwACUx/PH7azkXylFHQbt", "base64"));
const [SCALE, AT] = [2.35892e-05, -1.6488];

/** Above nought it is more likely a baby. */
export function babyLine(look: Int8Array): number {
  let sum = 0;
  for (let i = 0; i < LINE.length; i += 1) sum += LINE[i]! * look[i]!;
  return sum * SCALE + AT;
}
