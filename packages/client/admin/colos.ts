/**
 * Where Cloudflare's locations are, by their codes: airports nearby, as its
 * status page names them (29 December 2026). A line for each country.
 */
const LOCATIONS = `
Albania: TIA Tirana
Algeria: AAE Annaba, ALG Algiers, CZL Constantine, ORN Oran
Angola: LAD Luanda
Argentina: COR Córdoba, EZE Buenos Aires, NQN Neuquen
Armenia: EVN Yerevan
Australia: ADL Adelaide, BNE Brisbane, CBR Canberra, HBA Hobart, MEL Melbourne, PER Perth, SYD Sydney
Austria: VIE Vienna
Azerbaijan: GYD Baku, LLK Astara
Bahrain: BAH Manama
Bangladesh: CGP Chittagong, DAC Dhaka
Barbados: BGI Bridgetown
Belarus: MSQ Minsk
Belgium: BRU Brussels
Bhutan: PBH Thimphu
Bolivia: LPB La Paz
Botswana: GBE Gaborone
Brazil: ARU Aracatuba, BEL Belém, BSB Brasilia, CAW Campos dos Goytacazes, CFC Cacador, CGB Cuiaba, CNF Belo Horizonte, CWB Curitiba, FLN Florianopolis, FOR Fortaleza, GIG Rio de Janeiro, GRU São Paulo, GYN Goiania, JDO Juazeiro do Norte, JOI Joinville, MAO Manaus, NVT Timbo, PMW Palmas, POA Porto Alegre, QWJ Americana, RAO Ribeirao Preto, REC Recife, SJK São José dos Campos, SJP São José do Rio Preto, SOD Sorocaba, SSA Salvador, UDI Uberlandia, VCP Campinas, VIX Vitoria, XAP Chapeco
Brunei: BWN Bandar Seri Begawan
Bulgaria: SOF Sofia
Burkina Faso: OUA Ouagadougou
Cambodia: PNH Phnom Penh
Cameroon: DLA Douala
Canada: YHZ Halifax, YUL Montréal, YVR Vancouver, YWG Winnipeg, YXE Saskatoon, YYC Calgary, YYZ Toronto
Chile: ARI Arica, SCL Santiago
China: ACX Xingyi, AVA Anshun, CAN Guangzhou, CGD Changde, CGO Zhengzhou, CKG Chongqing, CSX Changsha, CTU Chengdu, CZX Changzhou, DLC Dalian, FOC Fuzhou, FUO Foshan, HAK Chengmai, HGH Shaoxing, HYN Taizhou, JXG Jiaxing, KHN Nanchang, KMG Kunming, KWE Guiyang, LHW Lanzhou, LYA Luoyang, PKX Beijing, SHA Shanghai, SJW Hengshui, SZX Shenzhen, TAO Qingdao, TEN Tongren, TNA Jinan, TYN Yangquan, WUH Wuhan, XFN Xiangyang, XIY Baoji
Colombia: BAQ Barranquilla, BOG Bogotá, CLO Cali, MDE Medellín
Congo - Kinshasa: FIH Kinshasa
Costa Rica: SJO San José
Croatia: ZAG Zagreb
Cyprus: LCA Nicosia
Czechia: PRG Prague
Côte d’Ivoire: ABJ Abidjan, ASK Yamoussoukro
Denmark: CPH Copenhagen
Djibouti: JIB Djibouti
Dominican Republic: SDQ Santo Domingo, STI Santiago de los Caballeros
Ecuador: GYE Guayaquil, UIO Quito
Egypt: CAI Cairo
Estonia: TLL Tallinn
Ethiopia: ADD Addis Ababa
Fiji: SUV Suva
Finland: HEL Helsinki
France: BOD Bordeaux, CDG Paris, LYS Lyon, MRS Marseille
French Polynesia: PPT Tahiti
Georgia: TBS Tbilisi
Germany: DUS Düsseldorf, FRA Frankfurt, HAM Hamburg, MUC Munich, STR Stuttgart, TXL Berlin
Ghana: ACC Accra
Greece: ATH Athens, SKG Thessaloniki
Grenada: GND St. George's
Guam: GUM Hagatna
Guatemala: GUA Guatemala City
Guyana: GEO Georgetown
Honduras: SAP San Pedro Sula, TGU Tegucigalpa
Hong Kong: HKG
Hungary: BUD Budapest
Iceland: KEF Reykjavík
India: AGR Agra, AIP Jalandhar, AMD Ahmedabad, BBI Bhubaneswar, BDQ Jamnagar, BLR Bangalore, BOM Mumbai, CCU Kolkata, CJB Coimbatore, CNN Kannur, COK Kochi, DED Dehradun, DEL New Delhi, HYD Hyderabad, IXC Chandigarh, JAI “Jaipur”, JRG Sambalpur, KNU Kanpur, LUH Ludhiana, MAA Chennai, NAG Nagpur, PAT Patna, PNQ Pune, TEZ Nagaon, UDR Udaipur
Indonesia: CGK Jakarta, DPS Denpasar, JOG Yogyakarta, MLG Malang
Iraq: BGW Baghdad, BSR Basra, EBL Erbil, ISU Sulaymaniyah, NJF Najaf, XNH Nasiriyah
Ireland: DUB Dublin
Israel: HFA Haifa, TLV Tel Aviv
Italy: FCO Rome, MXP Milan, PMO Palermo
Jamaica: KIN Kingston
Japan: FUK Fukuoka, KIX Osaka, NRT Tokyo, OKA Naha
Jordan: AMM Amman
Kaohsiung City: KHH
Kazakhstan: AKX Aktobe, ALA Almaty, NQZ Astana
Kenya: MBA Mombasa, NBO Nairobi
Kosovo: PRN Prishtine
Kuwait: KWI Kuwait City
Kyrgyzstan: FRU Bishkek
Laos: VTE Vientiane
Latvia: RIX Riga
Lebanon: BEY Beirut
Lithuania: VNO Vilnius
Luxembourg: LUX Luxembourg City
Macau: MFM
North Macedonia: SKP Skopje
Madagascar: TNR Antananarivo
Malawi: LLW Lilongwe
Malaysia: JHB Johor Bahru, KCH Kuching, KUL Kuala Lumpur
Maldives: MLE Male
Malta: MLA Valletta
Mauritius: MRU Port Louis
Mexico: GDL Guadalajara, MEX Mexico City, MTY Monterrey, QRO Queretaro
Moldova: KIV Chișinău
Mongolia: ULN Ulaanbaatar
Mozambique: MPM Maputo
Namibia: WDH Windhoek
Nepal: KTM Kathmandu
Netherlands: AMS Amsterdam
New Caledonia: NOU Noumea
New Zealand: AKL Auckland, CHC Christchurch, WLG Wellington
Nigeria: LOS Lagos
Norway: OSL Oslo
Oman: MCT Muscat
Pakistan: ISB Islamabad, KHI Karachi, LHE Lahore
Panama: PTY Panama City
Paraguay: ASU Asunción
Peru: LIM Lima
Philippines: CEB Cebu, CGY Cagayan de Oro, CRK Tarlac City, MNL Manila
Poland: WAW Warsaw, WRO Wroclaw
Portugal: LIS Lisbon
Puerto Rico: SJU San Juan
Qatar: DOH Doha
Ramallah: ZDM
Romania: OTP Bucharest
Russia: DME Moscow, LED Saint Petersburg
Rwanda: KGL Kigali
Réunion: RUN Saint-Denis
Saudi Arabia: DMM Dammam, JED Jeddah, RUH Riyadh
Senegal: DKR Dakar
Serbia: BEG Belgrade
Singapore: SIN Singapore
Slovakia: BTS Bratislava
Slovenia: LJU Ljubljana
South Africa: CPT Cape Town, DUR Durban, JNB Johannesburg
South Korea: ICN Seoul
Spain: BCN Barcelona, MAD Madrid
Sri Lanka: CMB Colombo
Suriname: PBM Paramaribo
Sweden: ARN Stockholm, GOT Gothenburg
Switzerland: GVA Geneva, ZRH Zurich
Taipei: TPE
Tajikistan: DYU Dushanbe
Tanzania: DAR Dar es Salaam
Thailand: BKK Bangkok, CNX Chiang Mai, URT Surat Thani
Trinidad & Tobago: POS Port of Spain
Tunisia: TUN Tunis
Türkiye: ADB Izmir, IST Istanbul
Uganda: EBB Kampala
Ukraine: KBP Kyiv
United Arab Emirates: DXB Dubai
United Kingdom: LHR London, MAN Manchester
United States: ABQ Albuquerque, ANC Anchorage, ATL Atlanta, AUS Austin, BGR Bangor, BNA Nashville, BOS Boston, CLE Cleveland, CLT Charlotte, CMH Columbus, CVG Cincinnati, DEN Denver, DFW Dallas, DTW Detroit, EWR Newark, FSD Sioux Falls, HNL Honolulu, IAD Ashburn, IAH Houston, IND Indianapolis, JAX Jacksonville, LAS Las Vegas, LAX Los Angeles, MCI Kansas City, MEM Memphis, MIA Miami, MSP Minneapolis, OKC Oklahoma City, OMA Omaha, ORD Chicago, ORF Norfolk, PDX Portland, PHL Philadelphia, PHX Phoenix, PIT Pittsburgh, RDU Durham, RIC Richmond, SAN San Diego, SAT San Antonio, SEA Seattle, SFO San Francisco, SJC San Jose, SLC Salt Lake City, SMF Sacramento, STL St. Louis, TLH Tallahassee, TPA Tampa
Vietnam: DAD Da Nang, HAN Hanoi, SGN Ho Chi Minh City
Zambia: LUN Lusaka
Zimbabwe: HRE Harare
`;

let places: Map<string, string> | null = null;
/** "LHR" is "London, United Kingdom"; null for one that isn't listed. */
export function coloPlace(code: string): string | null {
  places ??= new Map(LOCATIONS.trim().split("\n").flatMap((line) => {
    const [country, of] = line.split(": ") as [string, string];
    return of.split(", ").map((one): [string, string] => [one.slice(0, 3), one.length > 4 && one.slice(4) !== country ? `${one.slice(4)}, ${country}` : country]);
  }));
  return places.get(code) ?? null;
}
