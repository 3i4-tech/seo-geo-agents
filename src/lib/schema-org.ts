import { isRecord } from "./util.ts";

// schema.org's Organization and the types under it, LocalBusiness included, that a business site
// may use for itself.
const ORGANIZATION_TYPES = new Set(
  `Organization Corporation OnlineBusiness OnlineStore Airline Consortium Cooperative
  EducationalOrganization CollegeOrUniversity ElementarySchool HighSchool MiddleSchool Preschool
  School FundingScheme GovernmentOrganization LibrarySystem LocalBusiness MedicalOrganization NGO
  NewsMediaOrganization PerformingGroup DanceGroup MusicGroup TheaterGroup PoliticalParty Project
  FundingAgency ResearchOrganization ResearchProject SearchRescueOrganization SportsOrganization
  SportsTeam WorkersUnion
  AnimalShelter ArchiveOrganization AutomotiveBusiness AutoBodyShop AutoDealer AutoPartsStore
  AutoRental AutoRepair AutoWash GasStation MotorcycleDealer MotorcycleRepair ChildCare Dentist
  DryCleaningOrLaundry EmergencyService FireStation Hospital PoliceStation EmploymentAgency
  EntertainmentBusiness AdultEntertainment AmusementPark ArtGallery Casino ComedyClub MovieTheater
  NightClub FinancialService AccountingService AutomatedTeller BankOrCreditUnion InsuranceAgency
  FoodEstablishment Bakery BarOrPub Brewery CafeOrCoffeeShop Distillery FastFoodRestaurant
  IceCreamShop Restaurant Winery GovernmentOffice PostOffice HealthAndBeautyBusiness BeautySalon
  DaySpa HairSalon HealthClub NailSalon TattooParlor HomeAndConstructionBusiness Electrician
  GeneralContractor HVACBusiness HousePainter Locksmith MovingCompany Plumber RoofingContractor
  InternetCafe LegalService Attorney Notary Library LodgingBusiness BedAndBreakfast Campground
  Hostel Hotel Motel Resort SkiResort VacationRental MedicalBusiness CommunityHealth Dermatology
  DietNutrition Emergency Geriatric Gynecologic MedicalClinic CovidTestingFacility Midwifery
  Nursing Obstetric Oncologic Optician Optometric Otolaryngologic Pediatric Pharmacy Physician
  IndividualPhysician PhysiciansOffice Physiotherapy PlasticSurgery Podiatric PrimaryCare
  Psychiatric PublicHealth VeterinaryCare DiagnosticLab ProfessionalService RadioStation
  RealEstateAgent RecyclingCenter SelfStorage ShoppingCenter SportsActivityLocation BowlingAlley
  ExerciseGym GolfCourse PublicSwimmingPool SportsClub StadiumOrArena TennisComplex Store BikeStore
  BookStore ClothingStore ComputerStore ConvenienceStore DepartmentStore ElectronicsStore Florist
  FurnitureStore GardenStore GroceryStore HardwareStore HobbyShop HomeGoodsStore JewelryStore
  LiquorStore MensClothingStore MobilePhoneStore MovieRentalStore MusicStore OfficeEquipmentStore
  OutletStore PawnShop PetStore ShoeStore SportingGoodsStore TireShop ToyStore WholesaleStore
  TelevisionStation TouristInformationCenter TravelAgency`.split(/\s+/),
);

type Node = Record<string, unknown>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

const isOrganization = (node: Node): boolean =>
  list(node["@type"]).some(
    (type) =>
      typeof type === "string" &&
      ORGANIZATION_TYPES.has(type.replace(/^(https?:\/\/schema\.org\/|schema:)/i, "")),
  );

const isFilled = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(isFilled)
    : typeof value === "string"
      ? value.trim() !== ""
      : value !== null && value !== undefined;

// Where a page names its own business when no organisation stands on its own in the markup.
const OWN_BUSINESS = ["publisher", "mainEntity", "about", "provider"];

/**
 * The properties that the page's own organisation or local business has, over all the nodes that
 * describe it; null when there is none. A node inside another one (a partner, a review's author) is
 * somebody else and does not count, except as the page's publisher or subject.
 */
export function ownBusinessProperties(blocks: readonly unknown[]): Set<string> | null {
  const top = blocks
    .flatMap(list)
    .filter(isRecord)
    .flatMap((item) => ("@graph" in item ? [item, ...list(item["@graph"])] : [item]))
    .filter(isRecord);
  let own = top.filter(isOrganization);
  if (own.length === 0)
    own = top
      .flatMap((item) => OWN_BUSINESS.flatMap((property) => list(item[property])))
      .filter(isRecord)
      .filter(isOrganization);
  if (own.length === 0) return null;
  return new Set(
    own.flatMap((node) => Object.keys(node).filter((property) => isFilled(node[property]))),
  );
}
