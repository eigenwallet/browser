use anyhow::Result;
use moksha_esplora_balancer::Balancer;
use std::rc::Rc;

pub(crate) use moksha_esplora_balancer::{
    script_history, tip_height_of, Client as BackendClient, Error as EsploraError, SCRIPT_STATUS,
};

pub(crate) type Client = Rc<Balancer>;

pub(crate) fn connect(urls: impl IntoIterator<Item = String>) -> Result<Client> {
    Balancer::new(urls).map(Rc::new)
}
